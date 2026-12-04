/**
 * GALVANI Log Parser - Server log stream parser (JSONL, Nginx, Apache).
 *
 * Zero-crash invariant: Returns { logs, warnings } and never throws
 * on malformed JSON, broken UTF-8, truncated logs, or missing timestamps.
 */

import type { LogLevel, NormalizedLog } from "@/types/galvani";
import type { RedactionEvent } from "@/types/engine";

import { scrubString, scrubValue } from "./secretScrubber";

export interface LogParseResult {
  logs: NormalizedLog[];
  warnings: string[];
  redactions: RedactionEvent[];
}

/** Safe type guards */
function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeLevel(value: unknown): LogLevel {
  const level = typeof value === "string" ? value.toLowerCase() : "";
  if (level === "warning") return "warn";
  if (
    level === "trace" ||
    level === "debug" ||
    level === "info" ||
    level === "warn" ||
    level === "error" ||
    level === "fatal"
  ) {
    return level;
  }
  return "unknown";
}

function normalizeEpoch(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 100_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      return numeric < 100_000_000_000 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Parse a JSONL log line - structured format */
function parseJsonLine(
  rawLine: string,
  lineNumber: number,
  organ: { id: string; name: string },
  events: RedactionEvent[],
): NormalizedLog | null {
  // Scrub the line first to capture redactions before parsing
  const scrubbedLine = scrubString(rawLine, organ.name, `line ${lineNumber}`, events, lineNumber);

  let structured: Record<string, unknown> | null = null;
  try {
    structured = asRecord(JSON.parse(scrubbedLine));
  } catch {
    return null; // Not JSON, will fall back to text parsing
  }

  if (!structured) return null;

  // Extract timestamp from various field names
  const rawTimestamp =
    structured.timestamp ??
    structured.time ??
    structured.ts ??
    structured["@timestamp"] ??
    null;
  let epochMs = normalizeEpoch(rawTimestamp);
  if (epochMs === null) {
    epochMs = normalizeEpoch(structured.epochMs);
  }

  const message =
    asString(structured.message) ??
    asString(structured.msg) ??
    scrubbedLine;

  const requestId =
    asString(structured.requestId) ??
    asString(structured["x-request-id"]) ??
    asString(structured.request_id) ??
    asString(structured.traceId);

  const method = asString(structured.method);
  const path = asString(structured.path);
  const status = asNumber(structured.status);
  const durationMs = asNumber(structured.durationMs);
  const service = asString(structured.service);

  // Collect remaining fields with recursive scrubbing
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(structured)) {
    if (
      [
        "timestamp",
        "time",
        "ts",
        "@timestamp",
        "epochMs",
        "level",
        "severity",
        "message",
        "msg",
        "requestId",
        "x-request-id",
        "request_id",
        "traceId",
        "method",
        "path",
        "status",
        "durationMs",
        "service",
      ].includes(key)
    ) {
      continue;
    }
    // Recursively scrub nested values
    fields[key] = scrubValue(value, organ.name, `line ${lineNumber}.${key}`, events, lineNumber);
  }

  return {
    id: `log-${organ.id}-${lineNumber}`,
    organFileId: organ.id,
    lineNumber,
    epochMs,
    timestamp: epochMs !== null ? new Date(epochMs).toISOString() : null,
    rawTimestamp:
      typeof rawTimestamp === "string" || typeof rawTimestamp === "number"
        ? rawTimestamp
        : null,
    level: normalizeLevel(structured.level ?? structured.severity),
    service,
    message,
    requestId,
    method: method?.toUpperCase(),
    path,
    status,
    durationMs,
    fields,
    raw: scrubbedLine,
  };
}

/** Parse a plain text/Nginx-style log line */
function parseTextLine(
  rawLine: string,
  lineNumber: number,
  organ: { id: string; name: string },
  events: RedactionEvent[],
): NormalizedLog | null {
  // Scrub the line first
  const scrubbedLine = scrubString(rawLine, organ.name, `line ${lineNumber}`, events, lineNumber);
  let remainder = scrubbedLine;

  // Try to extract timestamp
  let rawTimestamp: string | number | null = null;
  let epochMs: number | null = null;

  // ISO 8601 format: 2026-11-27T13:14:52.000Z or with offset +05:30
  const isoMatch = remainder.match(
    /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s+(.*)$/i,
  );
  if (isoMatch) {
    rawTimestamp = isoMatch[1];
    epochMs = normalizeEpoch(isoMatch[1]);
    remainder = isoMatch[2];
  } else {
    // Epoch timestamp (seconds or milliseconds)
    const epochMatch = remainder.match(/^(\d{10}(?:\.\d+)?|\d{13})\s+(.*)$/);
    if (epochMatch) {
      rawTimestamp = Number(epochMatch[1]);
      epochMs = normalizeEpoch(rawTimestamp);
      remainder = epochMatch[2];
    }
  }

  // Extract HTTP method and path if present: GET /path HTTP/1.1
  const requestMatch = remainder.match(
    /\b(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\s+(\S+?)(?:\s+HTTP\/[\d.]+)?["\s]?(\d{3})\b/i,
  );

  // Extract request ID from various patterns
  const requestIdMatch = remainder.match(
    /(?:x-request-id|requestId|request_id)[=:]\s*([A-Za-z0-9_-]+)/i,
  );

  // Extract service name
  const serviceMatch = remainder.match(
    /(?:service|svc)[=:]\s*([A-Za-z0-9_-]+)/i,
  );

  // Extract log level
  const levelMatch = remainder.match(
    /\b(TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL)\b/i,
  );

  if (epochMs === null) {
    // No timestamp found - this is expected for some log formats
    // Don't treat as a warning since some logs don't have timestamps
  }

  return {
    id: `log-${organ.id}-${lineNumber}`,
    organFileId: organ.id,
    lineNumber,
    epochMs,
    timestamp: epochMs !== null ? new Date(epochMs).toISOString() : null,
    rawTimestamp,
    level: normalizeLevel(levelMatch?.[1]),
    service: serviceMatch?.[1],
    message: remainder,
    requestId: requestIdMatch?.[1],
    method: requestMatch?.[1]?.toUpperCase(),
    path: requestMatch?.[2],
    status: requestMatch ? Number(requestMatch[3]) : undefined,
    durationMs: undefined,
    fields: {},
    raw: scrubbedLine,
  };
}

/** Parse a log file into normalized log lines - zero-crash by design */
export function parseLogFile(
  content: string,
  organId: string,
  organName: string,
): LogParseResult {
  const logs: NormalizedLog[] = [];
  const warnings: string[] = [];
  const redactions: RedactionEvent[] = [];

  const lines = content.split(/\r?\n/);

  lines.forEach((rawLine, index) => {
    const lineNumber = index + 1;
    if (!rawLine.trim()) return;

    // Try JSON parsing first
    const jsonLog = parseJsonLine(rawLine, lineNumber, { id: organId, name: organName }, redactions);
    if (jsonLog) {
      logs.push(jsonLog);
      return;
    }

    // Fallback to text parsing
    const textLog = parseTextLine(rawLine, lineNumber, { id: organId, name: organName }, redactions);
    if (textLog) {
      logs.push(textLog);
    } else {
      // Non-parseable line - record as warning but don't crash
      warnings.push(`${organName}: unparseable line ${lineNumber} - recovered gracefully`);
    }
  });

  return { logs, warnings, redactions };
}
