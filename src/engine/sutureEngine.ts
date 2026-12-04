/**
 * GALVANI Suture Engine - Request/Log Correlation
 *
 * Creates "sutures" that stitch browser HAR entries to server log lines
 * using request-id, timestamp, endpoint, and status matching.
 *
 * Returns SutureLink objects with confidence scores and match rationale.
 */

import type { NormalizedLog, NormalizedRequest, SutureLink, SutureMatchKind } from "@/types/galvani";

export interface SutureResult {
  sutures: SutureLink[];
  vitals: {
    epochSec: number;
    offsetSec: number;
    avgLatencyMs: number;
    requestCount: number;
    error5xxCount: number;
    rateLimit429Count: number;
    bpm: number;
    status: "healthy" | "tachycardia" | "flatline";
  }[];
}

/** Compute a time window from requests and logs */
export function computeWindow(
  requests: NormalizedRequest[],
  logs: NormalizedLog[],
): { startEpochMs: number; endEpochMs: number; durationSeconds: number } {
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;

  for (const request of requests) {
    start = Math.min(start, request.startedAtEpochMs);
    end = Math.max(end, request.startedAtEpochMs + request.durationMs);
  }
  for (const log of logs) {
    if (log.epochMs === null) continue;
    start = Math.min(start, log.epochMs);
    end = Math.max(end, log.epochMs);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { startEpochMs: 0, endEpochMs: 0, durationSeconds: 0 };
  }

  return {
    startEpochMs: start,
    endEpochMs: end,
    durationSeconds: Math.max(1, Math.ceil((end - start) / 1000)),
  };
}

/** Build sutures by correlating requests to logs */
export function buildSutures(
  requests: NormalizedRequest[],
  logs: NormalizedLog[],
): SutureLink[] {
  const logsByRequestId = new Map<string, NormalizedLog[]>();
  for (const log of logs) {
    if (!log.requestId) continue;
    const bucket = logsByRequestId.get(log.requestId) ?? [];
    bucket.push(log);
    logsByRequestId.set(log.requestId, bucket);
  }

  const usedLogIds = new Set<string>();
  const sutures: SutureLink[] = [];
  const sortedRequests = [...requests].sort(
    (a, b) => a.startedAtEpochMs - b.startedAtEpochMs || a.id.localeCompare(b.id),
  );

  for (const request of sortedRequests) {
    let matches: NormalizedLog[] = [];
    let matchedOn: SutureMatchKind[] = [];
    let confidence = 0;
    let rationale = "";

    // Priority 1: Exact x-request-id match
    if (request.requestId && logsByRequestId.has(request.requestId)) {
      matches = [...(logsByRequestId.get(request.requestId) ?? [])];
      matchedOn = ["request-id"];
      confidence = 0.99;
      rationale = `Exact x-request-id match (${request.requestId}) across ${matches.length} log line(s).`;
    } else {
      // Priority 2: Endpoint + timestamp match within ±500ms
      matches = logs.filter(
        (log) =>
          !usedLogIds.has(log.id) &&
          log.epochMs !== null &&
          log.path === request.path &&
          Math.abs(log.epochMs - request.startedAtEpochMs) <= 500,
      );
      if (matches.length > 0) {
        matchedOn = ["endpoint", "timestamp"];
        confidence = 0.65;
        rationale = `Matched ${request.method} ${request.path} to ${matches.length} log line(s) within ±500ms.`;
      }
    }

    if (matches.length === 0) continue;

    // Sort matches by timestamp
    matches.sort(
      (a, b) => (a.epochMs ?? 0) - (b.epochMs ?? 0) || a.id.localeCompare(b.id),
    );

    // Limit to 12 matches to prevent explosion
    const limited = matches.slice(0, 12);
    for (const log of limited) usedLogIds.add(log.id);

    const timeDeltaMs = Math.min(
      ...limited.map((log) =>
        Math.abs((log.epochMs ?? request.startedAtEpochMs) - request.startedAtEpochMs),
      ),
    );

    sutures.push({
      id: `suture-${request.id}`,
      requestId: request.id,
      logIds: limited.map((log) => log.id),
      confidence,
      matchedOn,
      timeDeltaMs,
      rationale,
    });
  }

  return sutures;
}

/** Build vital signs buckets from requests */
export function buildVitals(
  requests: NormalizedRequest[],
  window: { startEpochMs: number; endEpochMs: number; durationSeconds: number },
): Array<{ epochSec: number; offsetSec: number; avgLatencyMs: number; requestCount: number; error5xxCount: number; rateLimit429Count: number; bpm: number; status: "healthy" | "tachycardia" | "flatline"; }> {
  const buckets: Array<{ epochSec: number; offsetSec: number; avgLatencyMs: number; requestCount: number; error5xxCount: number; rateLimit429Count: number; bpm: number; status: "healthy" | "tachycardia" | "flatline"; }> = [];
  const durationSec = Math.max(0, Math.ceil(window.durationSeconds));

  for (let offsetSec = 0; offsetSec < durationSec; offsetSec += 1) {
    const from = window.startEpochMs + offsetSec * 1000;
    const to = from + 1000;
    const inBucket = requests.filter(
      (request) =>
        request.startedAtEpochMs >= from && request.startedAtEpochMs < to,
    );
    const requestCount = inBucket.length;
    const avgLatencyMs = requestCount
      ? Math.round(
          inBucket.reduce((sum, request) => sum + request.durationMs, 0) /
            requestCount,
        )
      : 0;
    const error5xxCount = inBucket.filter(
      (request) => request.status >= 500,
    ).length;
    const rateLimit429Count = inBucket.filter(
      (request) => request.status === 429,
    ).length;

    let status: "healthy" | "tachycardia" | "flatline" = "healthy";
    if (
      requestCount > 0 &&
      error5xxCount >= Math.max(1, Math.ceil(requestCount * 0.5))
    ) {
      status = "flatline";
    } else if (
      rateLimit429Count > 0 ||
      avgLatencyMs > 800 ||
      requestCount > 12
    ) {
      status = "tachycardia";
    } else if (requestCount === 0 && buckets[offsetSec - 1]?.status === "flatline") {
      status = "flatline";
    }

    buckets.push({
      epochSec: Math.floor(from / 1000),
      offsetSec,
      avgLatencyMs,
      requestCount,
      error5xxCount,
      rateLimit429Count,
      bpm: requestCount,
      status,
    });
  }

  return buckets;
}
