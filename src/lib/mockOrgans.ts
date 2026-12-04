/**
 * Temporary, forgiving organ parsers used by the mock engine adapter.
 * The production implementations live in src/parsers and src/engine.
 */
import { load as loadYaml } from "js-yaml";

import type {
  ConfigFinding,
  LogLevel,
  NormalizedLog,
  NormalizedRequest,
  OrganFile,
  RequestTimings,
} from "@/types/galvani";
import type { RedactionEvent } from "@/types/engine";

export interface OrganParseResult {
  requests: NormalizedRequest[];
  logs: NormalizedLog[];
  configFindings: ConfigFinding[];
  redactions: RedactionEvent[];
  warnings: string[];
}

const JWT_PATTERN = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_PARAM_PATTERN =
  /([?&](?:token|access_token|api_key|apikey|secret|password)=)([^&#\s"']+)/gi;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pushRedaction(
  events: RedactionEvent[],
  organName: string,
  kind: RedactionEvent["kind"],
  location: string,
  line?: number,
): void {
  events.push({
    organName,
    kind,
    location,
    ...(line !== undefined ? { line } : {}),
  });
}

/** Scrub one string and record deterministic redaction events. */
export function scrubText(
  input: string,
  organName: string,
  location: string,
  events: RedactionEvent[],
  line?: number,
): string {
  let output = input;

  output = output.replace(BEARER_PATTERN, () => {
    pushRedaction(events, organName, "BEARER", location, line);
    return "[REDACTED_BEARER]";
  });
  output = output.replace(JWT_PATTERN, () => {
    pushRedaction(events, organName, "JWT", location, line);
    return "[REDACTED_JWT]";
  });
  output = output.replace(SECRET_PARAM_PATTERN, (_match, prefix: string) => {
    pushRedaction(events, organName, "SECRET", location, line);
    return `${prefix}[REDACTED_SECRET]`;
  });
  output = output.replace(EMAIL_PATTERN, () => {
    pushRedaction(events, organName, "EMAIL", location, line);
    return "[REDACTED_EMAIL]";
  });

  return output;
}

function scrubUnknown(
  value: unknown,
  organName: string,
  location: string,
  events: RedactionEvent[],
  line?: number,
): unknown {
  if (typeof value === "string") {
    return scrubText(value, organName, location, events, line);
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      scrubUnknown(entry, organName, location, events, line),
    );
  }
  const record = asRecord(value);
  if (record) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      result[key] = scrubUnknown(
        entry,
        organName,
        `${location}.${key}`,
        events,
        line,
      );
    }
    return result;
  }
  return value;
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

function parseHeaders(
  value: unknown,
  organ: OrganFile,
  location: string,
  events: RedactionEvent[],
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!Array.isArray(value)) return headers;

  for (const item of value) {
    const record = asRecord(item);
    if (!record) continue;
    const name = asString(record.name);
    if (!name) continue;
    const rawValue = asString(record.value) ?? "";
    headers[name.toLowerCase()] = scrubText(
      rawValue,
      organ.name,
      `${location}.${name}`,
      events,
    );
  }
  return headers;
}

function parseTimings(value: unknown): RequestTimings | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  return {
    blockedMs: asNumber(record.blocked),
    dnsMs: asNumber(record.dns),
    connectMs: asNumber(record.connect),
    sslMs: asNumber(record.ssl),
    sendMs: asNumber(record.send) ?? 0,
    waitMs: asNumber(record.wait) ?? 0,
    receiveMs: asNumber(record.receive) ?? 0,
  };
}

function parseHar(
  organ: OrganFile,
  events: RedactionEvent[],
  warnings: string[],
): NormalizedRequest[] {
  let root: unknown;
  try {
    root = JSON.parse(organ.content);
  } catch (error) {
    warnings.push(`${organ.name}: invalid HAR JSON (${errorMessage(error)})`);
    return [];
  }

  const log = asRecord(asRecord(root)?.log);
  const entries = log?.entries;
  if (!Array.isArray(entries)) {
    warnings.push(`${organ.name}: HAR log.entries is missing or not an array`);
    return [];
  }

  const requests: NormalizedRequest[] = [];

  entries.forEach((entryValue, index) => {
    const entry = asRecord(entryValue);
    if (!entry) {
      warnings.push(`${organ.name}: skipped malformed entry ${index}`);
      return;
    }
    const request = asRecord(entry.request) ?? {};
    const response = asRecord(entry.response) ?? {};
    const content = asRecord(response.content) ?? {};
    const postData = asRecord(request.postData);

    const location = `entries[${index}]`;
    const requestHeaders = parseHeaders(
      request.headers,
      organ,
      `${location}.request.headers`,
      events,
    );
    const responseHeaders = parseHeaders(
      response.headers,
      organ,
      `${location}.response.headers`,
      events,
    );

    const rawUrl = asString(request.url) ?? "";
    const url = scrubText(
      rawUrl,
      organ.name,
      `${location}.request.url`,
      events,
    );

    let scheme: string | undefined;
    let host = "";
    let path = url;
    const queryString: Record<string, string> = {};
    try {
      const parsedUrl = new URL(url);
      scheme = parsedUrl.protocol.replace(":", "");
      host = parsedUrl.host;
      path = parsedUrl.pathname;
      parsedUrl.searchParams.forEach((value, key) => {
        queryString[key] = value;
      });
    } catch {
      const queryIndex = url.indexOf("?");
      if (queryIndex >= 0) {
        path = url.slice(0, queryIndex);
        const params = new URLSearchParams(url.slice(queryIndex + 1));
        params.forEach((value, key) => {
          queryString[key] = value;
        });
      }
    }

    const startedAtRaw = entry.startedDateTime;
    let startedAt: string;
    let startedAtEpochMs: number;
    if (typeof startedAtRaw === "string") {
      startedAt = startedAtRaw;
      const parsed = Date.parse(startedAtRaw);
      if (Number.isFinite(parsed)) {
        startedAtEpochMs = parsed;
      } else {
        startedAtEpochMs = 0;
        warnings.push(
          `${organ.name}: invalid startedDateTime at entry ${index}`,
        );
      }
    } else {
      const epoch = normalizeEpoch(startedAtRaw);
      startedAtEpochMs = epoch ?? 0;
      startedAt = new Date(startedAtEpochMs).toISOString();
      if (epoch === null) {
        warnings.push(`${organ.name}: missing startedDateTime at entry ${index}`);
      }
    }

    const method = (asString(request.method) ?? "GET").toUpperCase();
    const status = asNumber(response.status) ?? 0;
    const durationMs = asNumber(entry.time) ?? 0;
    const requestBodyRaw = asString(postData?.text);
    const responseBodyRaw = asString(content.text);
    const requestBody =
      requestBodyRaw !== undefined
        ? scrubText(
            requestBodyRaw,
            organ.name,
            `${location}.request.body`,
            events,
          )
        : undefined;
    const responseBody =
      responseBodyRaw !== undefined
        ? scrubText(
            responseBodyRaw,
            organ.name,
            `${location}.response.body`,
            events,
          )
        : undefined;

    const tags = [
      method.toLowerCase(),
      status >= 500 ? "5xx" : status >= 400 ? "4xx" : "ok",
    ];
    const requestId = requestHeaders["x-request-id"];
    if (requestId) tags.push("correlated");

    requests.push({
      id: `req-${organ.id}-${index}`,
      organFileId: organ.id,
      entryIndex: index,
      requestId,
      method,
      url,
      scheme,
      host,
      path,
      queryString,
      httpVersion: asString(request.httpVersion),
      status,
      statusText: asString(response.statusText) ?? "",
      startedAt,
      startedAtEpochMs,
      durationMs,
      requestHeaders,
      responseHeaders,
      requestBody,
      responseBody,
      responseMimeType: asString(content.mimeType),
      responseSizeBytes: asNumber(content.size),
      serverIpAddress: asString(entry.serverIPAddress),
      timings: parseTimings(entry.timings),
      tags,
    });
  });

  return requests;
}

function parseLog(
  organ: OrganFile,
  events: RedactionEvent[],
  warnings: string[],
): NormalizedLog[] {
  const logs: NormalizedLog[] = [];
  const lines = organ.content.split(/\r?\n/);

  lines.forEach((rawLine, index) => {
    const lineNumber = index + 1;
    if (!rawLine.trim()) return;

    // Scrub the raw line first, then parse the scrubbed text so raw, message,
    // and fields all share one set of redaction events.
    const scrubbedLine = scrubText(
      rawLine,
      organ.name,
      `line ${lineNumber}`,
      events,
      lineNumber,
    );

    let structured: Record<string, unknown> | null = null;
    try {
      structured = asRecord(JSON.parse(scrubbedLine));
    } catch {
      structured = null;
    }

    if (structured) {
      const rawTimestamp =
        structured.timestamp ??
        structured.time ??
        structured.ts ??
        structured["@timestamp"] ??
        null;
      let epochMs = normalizeEpoch(rawTimestamp);
      if (epochMs === null) epochMs = normalizeEpoch(structured.epochMs);
      const message =
        asString(structured.message) ?? asString(structured.msg) ?? scrubbedLine;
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
        fields[key] = value;
      }

      logs.push({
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
      });
      return;
    }

    // Plain text / Nginx-style fallback.
    let remainder = scrubbedLine;
    let rawTimestamp: string | number | null = null;
    let epochMs: number | null = null;

    const isoMatch = remainder.match(
      /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s*(.*)$/,
    );
    if (isoMatch) {
      rawTimestamp = isoMatch[1];
      epochMs = normalizeEpoch(isoMatch[1]);
      remainder = isoMatch[2];
    } else {
      const epochMatch = remainder.match(
        /^(\d{10}(?:\.\d+)?|\d{13})\s+(.*)$/,
      );
      if (epochMatch) {
        rawTimestamp = Number(epochMatch[1]);
        epochMs = normalizeEpoch(rawTimestamp);
        remainder = epochMatch[2];
      }
    }

    const levelMatch = remainder.match(
      /\b(TRACE|DEBUG|INFO|WARN(?:ING)?|ERROR|FATAL)\b/i,
    );
    const requestMatch = remainder.match(
      /\b(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\s+(\S+?)(?:\s+HTTP\/[\d.]+)?"?\s+(\d{3})\b/i,
    );
    const requestIdMatch = remainder.match(
      /(?:x-request-id|requestId|request_id)[=:"]+\s*([A-Za-z0-9_-]+)/i,
    );
    const serviceMatch = remainder.match(
      /(?:service|svc)[=:]\s*([A-Za-z0-9_-]+)/i,
    );

    if (epochMs === null) {
      warnings.push(
        `${organ.name}: no parseable timestamp on line ${lineNumber}`,
      );
    }

    logs.push({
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
    });
  });

  return logs;
}

function findLine(content: string, key: string): number | undefined {
  const index = content
    .split(/\r?\n/)
    .findIndex((line) => line.includes(key));
  return index >= 0 ? index + 1 : undefined;
}

function parseConfig(
  organ: OrganFile,
  events: RedactionEvent[],
  warnings: string[],
): ConfigFinding[] {
  // Scan the raw text once so secrets in config are recorded even if they do
  // not participate in a rule below.
  organ.content.split(/\r?\n/).forEach((line, index) => {
    scrubText(line, organ.name, `line ${index + 1}`, events, index + 1);
  });

  let config: unknown;
  try {
    config = loadYaml(organ.content) ?? {};
  } catch (error) {
    warnings.push(`${organ.name}: invalid YAML/JSON (${errorMessage(error)})`);
    return [];
  }

  const findings: ConfigFinding[] = [];

  const addFinding = (
    finding: Omit<ConfigFinding, "id" | "organFileId">,
  ): void => {
    findings.push({
      id: `cfg-${organ.id}-${findings.length}`,
      organFileId: organ.id,
      ...finding,
    });
  };

  const visit = (node: unknown, pathParts: string[]): void => {
    if (Array.isArray(node)) {
      node.forEach((entry, index) =>
        visit(entry, [...pathParts, String(index)]),
      );
      return;
    }
    const record = asRecord(node);
    if (!record) return;

    const keys = Object.keys(record);
    const originKey = keys.find(
      (key) =>
        /access-control-allow-origin/i.test(key) ||
        key.toLowerCase() === "allow_origin" ||
        key.toLowerCase() === "allowed_origin",
    );
    const credentialsKey = keys.find(
      (key) =>
        key.toLowerCase() === "allow_credentials" ||
        key.toLowerCase() === "allowcredentials" ||
        /access-control-allow-credentials/i.test(key),
    );

    if (originKey && credentialsKey) {
      const originValue = record[originKey];
      const credentialsValue = record[credentialsKey];
      if (
        String(originValue).trim() === "*" &&
        (credentialsValue === true ||
          String(credentialsValue).toLowerCase() === "true")
      ) {
        addFinding({
          path: [...pathParts, originKey].join("."),
          key: originKey,
          value: "*",
          line: findLine(organ.content, originKey),
          ruleId: "cors-wildcard-credentials",
          severity: "critical",
          title: "Wildcard CORS with credentials",
          description: `${originKey}: "*" combined with ${credentialsKey}: true lets any origin attempt credentialed reads and is rejected by browsers.`,
          recommendation:
            "Reflect only trusted origins and keep allow_credentials enabled, or disable credentials for public resources.",
        });
      }
    }

    const maxRetriesKey = keys.find(
      (key) => key.toLowerCase() === "max_retries",
    );
    const hasBackoff = keys.some(
      (key) => key.toLowerCase() === "retry_backoff",
    );
    if (maxRetriesKey && !hasBackoff) {
      addFinding({
        path: [...pathParts, "retry_backoff"].join("."),
        key: "retry_backoff",
        value: null,
        line: findLine(organ.content, maxRetriesKey),
        ruleId: "retry-backoff-missing",
        severity: "medium",
        title: "Retry policy has no exponential backoff",
        description: `${maxRetriesKey} is configured but no retry_backoff is defined, so retries may fire immediately.`,
        recommendation:
          "Set retry_backoff: exponential with jitter and respect Retry-After headers.",
      });
    }

    for (const [key, value] of Object.entries(record)) {
      const path = [...pathParts, key];

      if (
        /^pool_size$/i.test(key) &&
        typeof value === "number" &&
        value < 5
      ) {
        addFinding({
          path: path.join("."),
          key,
          value,
          line: findLine(organ.content, key),
          ruleId: "db-pool-too-small",
          severity: value <= 3 ? "critical" : "high",
          title: `Database connection pool is only ${value}`,
          description: `${path.join(".")} allows ${value} concurrent connection(s). A small traffic burst can exhaust the pool and stall every request.`,
          recommendation:
            "Raise pool_size to at least 20 and add pool wait/timeout alerts before the next traffic event.",
        });
      }

      if (
        /^retry_backoff$/i.test(key) &&
        typeof value === "string" &&
        ["none", "off", "fixed", "linear", "0"].includes(value.toLowerCase())
      ) {
        addFinding({
          path: path.join("."),
          key,
          value,
          line: findLine(organ.content, key),
          ruleId: "retry-backoff-disabled",
          severity: "high",
          title: "Retries use zero backoff",
          description: `${path.join(".")} is "${value}", so clients retry as fast as the network allows and amplify outages.`,
          recommendation:
            "Use exponential backoff with jitter and honor Retry-After responses.",
        });
      }

      if (
        /^(password|passwd|secret|api_key|apikey|access_token)$/i.test(key) &&
        typeof value === "string" &&
        value.length >= 8 &&
        !/^\[REDACTED_/.test(value) &&
        !/^(true|false|none|null|token)$/i.test(value)
      ) {
        pushRedaction(
          events,
          organ.name,
          "SECRET",
          path.join("."),
          findLine(organ.content, key),
        );
        addFinding({
          path: path.join("."),
          key,
          value: "[REDACTED_SECRET]",
          line: findLine(organ.content, key),
          ruleId: "hardcoded-secret",
          severity: "high",
          title: `Hardcoded secret in ${key}`,
          description: `${path.join(".")} contains a plaintext credential that would be exposed in exports and logs.`,
          recommendation:
            "Move the secret to a managed secret store and rotate it immediately.",
        });
      }

      visit(value, path);
    }
  };

  visit(config, []);
  return findings;
}

export function parseOrgans(organs: OrganFile[]): OrganParseResult {
  const result: OrganParseResult = {
    requests: [],
    logs: [],
    configFindings: [],
    redactions: [],
    warnings: [],
  };

  for (const organ of organs) {
    try {
      if (organ.type === "har" || organ.format === "har") {
        result.requests.push(
          ...parseHar(organ, result.redactions, result.warnings),
        );
      } else if (organ.type === "log") {
        result.logs.push(
          ...parseLog(organ, result.redactions, result.warnings),
        );
      } else if (organ.type === "config") {
        result.configFindings.push(
          ...parseConfig(organ, result.redactions, result.warnings),
        );
      } else {
        result.warnings.push(
          `${organ.name}: unknown organ type "${organ.type}"`,
        );
      }
    } catch (error) {
      result.warnings.push(
        `${organ.name}: parser recovered from ${errorMessage(error)}`,
      );
    }
  }

  return result;
}