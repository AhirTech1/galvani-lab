/**
 * GALVANI HAR Parser - Browser network trace parser.
 *
 * Zero-crash invariant: Returns { requests, warnings } and never throws
 * on malformed JSON, broken UTF-8, truncated HAR files, or missing timestamps.
 */

import type { NormalizedRequest, RequestTimings } from "@/types/galvani";
import type { RedactionEvent } from "@/types/engine";

import { scrubString } from "./secretScrubber";

export interface HarParseResult {
  requests: NormalizedRequest[];
  warnings: string[];
}

/** Safe record type guard */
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

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function asRecordArray(value: unknown): Record<string, unknown>[] {
  return asArray<Record<string, unknown>>(value);
}

/** Parse HAR timing breakdown safely */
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

/** Parse HAR headers into a record, scrubbing values */
function parseHeaders(
  value: unknown,
  organName: string,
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
    headers[name.toLowerCase()] = scrubString(
      rawValue,
      organName,
      `${location}.${name}`,
      events,
    );
  }
  return headers;
}

/** Parse a URL and extract components, scrubbing the full URL */
function parseUrl(
  rawUrl: string,
  organName: string,
  location: string,
  events: RedactionEvent[],
): {
  url: string;
  scheme?: string;
  host: string;
  path: string;
  queryString: Record<string, string>;
} {
  let url = scrubString(rawUrl, organName, location, events);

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
      queryString[key] = scrubString(value, organName, `${location}.${key}`, events);
    });
  } catch {
    // Fallback for malformed URLs
    const queryIndex = url.indexOf("?");
    if (queryIndex >= 0) {
      path = url.slice(0, queryIndex);
      try {
        const params = new URLSearchParams(url.slice(queryIndex + 1));
        params.forEach((value, key) => {
          queryString[key] = scrubString(value, organName, `${location}.${key}`, events);
        });
      } catch {
        // If URL parsing fails, just use raw query string
      }
    }
  }

  return { url, scheme, host, path, queryString };
}

/** Parse a HAR entry into a NormalizedRequest, zero-crash */
function parseHarEntry(
  entryValue: unknown,
  organ: { id: string; name: string },
  index: number,
  events: RedactionEvent[],
  warnings: string[],
): NormalizedRequest | null {
  const entry = asRecord(entryValue);
  if (!entry) {
    warnings.push(`${organ.name}: skipped malformed entry ${index}`);
    return null;
  }

  const request = asRecord(entry.request) ?? {};
  const response = asRecord(entry.response) ?? {};
  const content = asRecord(response.content) ?? {};
  const postData = asRecord(request.postData);

  const location = `entries[${index}]`;
  const requestHeaders = parseHeaders(
    request.headers,
    organ.name,
    `${location}.request.headers`,
    events,
  );
  const responseHeaders = parseHeaders(
    response.headers,
    organ.name,
    `${location}.response.headers`,
    events,
  );

  const rawUrl = asString(request.url) ?? "";
  const { url, scheme, host, path, queryString } = parseUrl(
    rawUrl,
    organ.name,
    `${location}.request.url`,
    events,
  );

  // Parse startedDateTime - zero-crash on any format
  const startedAtRaw = entry.startedDateTime;
  let startedAt: string;
  let startedAtEpochMs: number;

  if (typeof startedAtRaw === "string") {
    const parsed = Date.parse(startedAtRaw);
    if (Number.isFinite(parsed)) {
      startedAt = startedAtRaw;
      startedAtEpochMs = parsed;
    } else {
      startedAt = new Date(0).toISOString();
      startedAtEpochMs = 0;
      warnings.push(`${organ.name}: invalid startedDateTime at entry ${index}`);
    }
  } else if (typeof startedAtRaw === "number" && Number.isFinite(startedAtRaw)) {
    // Handle epoch seconds or milliseconds
    startedAtEpochMs = startedAtRaw < 100_000_000_000 ? startedAtRaw * 1000 : startedAtRaw;
    startedAt = new Date(startedAtEpochMs).toISOString();
  } else {
    startedAt = new Date(0).toISOString();
    startedAtEpochMs = 0;
    warnings.push(`${organ.name}: missing startedDateTime at entry ${index}`);
  }

  const method = (asString(request.method) ?? "GET").toUpperCase();
  const status = asNumber(response.status) ?? 0;
  const durationMs = asNumber(entry.time) ?? 0;

  const requestBodyRaw = asString(postData?.text);
  const requestBody = requestBodyRaw !== undefined
    ? scrubString(requestBodyRaw, organ.name, `${location}.request.body`, events)
    : undefined;

  const responseBodyRaw = asString(content.text);
  const responseBody = responseBodyRaw !== undefined
    ? scrubString(responseBodyRaw, organ.name, `${location}.response.body`, events)
    : undefined;

  const requestId = requestHeaders["x-request-id"];
  const tags = [
    method.toLowerCase(),
    status >= 500 ? "5xx" : status >= 400 ? "4xx" : "ok",
    ...(requestId ? ["correlated"] : []),
  ];

  return {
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
  };
}

/** Parse a HAR file into normalized requests - zero-crash by design */
export function parseHarFile(
  content: string,
  organId: string,
  organName: string,
): HarParseResult {
  const requests: NormalizedRequest[] = [];
  const warnings: string[] = [];
  const redactions: RedactionEvent[] = [];

  // Zero-crash: catch JSON parse errors
  let root: unknown;
  try {
    root = JSON.parse(content);
  } catch (error) {
    warnings.push(`${organName}: invalid HAR JSON - recovered gracefully`);
    return { requests, warnings };
  }

  // Zero-crash: navigate structure defensively
  const log = asRecord(asRecord(root)?.log);
  const entries = asArray<unknown>(log?.entries);
  if (entries.length === 0) {
    warnings.push(`${organName}: HAR log.entries is missing or empty`);
    return { requests, warnings };
  }

  // Parse each entry - individual entry failures don't crash the parser
  entries.forEach((entryValue, index) => {
    const request = parseHarEntry(entryValue, { id: organId, name: organName }, index, redactions, warnings);
    if (request) {
      requests.push(request);
    }
  });

  return { requests, warnings };
}
