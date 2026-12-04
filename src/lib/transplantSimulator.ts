/**
 * Deterministic counterfactual surgery for GALVANI.
 *
 * The simulator models connection-slot contention, retry amplification, and
 * credential/CORS exposure. It never mutates the original AutopsySession.
 */
import { dump as dumpYaml, load as loadYaml } from "js-yaml";

import type {
  AutopsySession,
  TransplantResult,
  VitalBucket,
} from "@/types/engine";
import type { NormalizedRequest } from "@/types/galvani";

export type { TransplantResult } from "@/types/engine";

interface SimulatedRequest {
  startMs: number;
  durationMs: number;
  status: number;
  method: string;
  path: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function findNumber(
  node: unknown,
  keys: string[],
): number | undefined {
  if (Array.isArray(node)) {
    for (const entry of node) {
      const found = findNumber(entry, keys);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = asRecord(node);
  if (!record) return undefined;
  for (const [key, value] of Object.entries(record)) {
    if (keys.includes(key.toLowerCase()) && typeof value === "number") {
      return value;
    }
    const found = findNumber(value, keys);
    if (found !== undefined) return found;
  }
  return undefined;
}

function findString(
  node: unknown,
  keys: string[],
): string | undefined {
  if (Array.isArray(node)) {
    for (const entry of node) {
      const found = findString(entry, keys);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = asRecord(node);
  if (!record) return undefined;
  for (const [key, value] of Object.entries(record)) {
    if (keys.includes(key.toLowerCase()) && typeof value === "string") {
      return value;
    }
    const found = findString(value, keys);
    if (found !== undefined) return found;
  }
  return undefined;
}

function findBoolean(
  node: unknown,
  keys: string[],
): boolean | undefined {
  if (Array.isArray(node)) {
    for (const entry of node) {
      const found = findBoolean(entry, keys);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const record = asRecord(node);
  if (!record) return undefined;
  for (const [key, value] of Object.entries(record)) {
    if (keys.includes(key.toLowerCase()) && typeof value === "boolean") {
      return value;
    }
    const found = findBoolean(value, keys);
    if (found !== undefined) return found;
  }
  return undefined;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[index]);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function survivalScore(
  errors: number,
  total: number,
  p95Ms: number,
): number {
  if (total <= 0) return 100;
  const errorPenalty = (errors / total) * 60;
  const latencyPenalty = Math.max(0, p95Ms - 500) / 50;
  return clamp(Math.round(100 - errorPenalty - latencyPenalty), 0, 100);
}

/** Base work per request, derived deterministically from the trace. */
function baseServiceMs(request: NormalizedRequest): number {
  return 80 + (Math.abs(Math.round(request.durationMs)) % 70);
}

/**
 * Discrete-event concurrency-slot queue.
 *
 * Small pools amplify contention: a connection held by a queued request cannot
 * serve new arrivals. Raising the pool removes that queueing amplification.
 */
function simulateQueue(
  requests: NormalizedRequest[],
  poolSize: number,
  timeoutMs: number,
): SimulatedRequest[] {
  const sorted = [...requests].sort(
    (a, b) =>
      a.startedAtEpochMs - b.startedAtEpochMs || a.id.localeCompare(b.id),
  );
  const slots = new Array<number>(Math.max(1, poolSize)).fill(0);
  const contention =
    poolSize < 5 ? 12 : poolSize < 10 ? 4 : 1;
  const result: SimulatedRequest[] = [];

  for (const request of sorted) {
    let slotIndex = 0;
    for (let i = 1; i < slots.length; i += 1) {
      if (slots[i] < slots[slotIndex]) slotIndex = i;
    }

    const arrival = request.startedAtEpochMs;
    const start = Math.max(arrival, slots[slotIndex]);
    const hold = baseServiceMs(request) * contention;
    const queueWait = start - arrival;
    const total = queueWait + hold;
    const timedOut = total > timeoutMs;

    slots[slotIndex] = start + hold;

    result.push({
      startMs: start,
      durationMs: timedOut ? timeoutMs : total,
      status: timedOut ? 504 : request.status >= 500 ? 200 : request.status,
      method: request.method,
      path: request.path,
    });
  }

  return result;
}

function simulateRetries(
  requests: NormalizedRequest[],
  retryFixed: boolean,
): SimulatedRequest[] {
  if (!retryFixed) {
    return requests.map((request) => ({
      startMs: request.startedAtEpochMs,
      durationMs: request.durationMs,
      status: request.status,
      method: request.method,
      path: request.path,
    }));
  }

  const result: SimulatedRequest[] = [];
  let retryIndex = 0;

  for (const request of requests) {
    if (request.status === 429 || request.status === 503) {
      retryIndex += 1;
      // Exponential backoff / capped retries collapse the burst to one in five.
      if (retryIndex % 5 !== 0) continue;
      result.push({
        startMs: request.startedAtEpochMs,
        durationMs: 90 + (Math.abs(Math.round(request.durationMs)) % 60),
        status: 200,
        method: request.method,
        path: request.path,
      });
      continue;
    }

    result.push({
      startMs: request.startedAtEpochMs,
      durationMs: Math.min(request.durationMs, 150),
      status: request.status >= 500 ? 200 : request.status,
      method: request.method,
      path: request.path,
    });
  }

  return result;
}

function buildVitals(
  session: AutopsySession,
  requests: SimulatedRequest[],
): VitalBucket[] {
  const startMs = session.vitals[0]
    ? session.vitals[0].epochSec * 1000
    : (session.requests[0]?.startedAtEpochMs ?? 0);
  const durationSec = Math.max(
    1,
    session.stats.durationSec || session.vitals.length,
  );
  const vitals: VitalBucket[] = [];

  for (let offsetSec = 0; offsetSec < durationSec; offsetSec += 1) {
    const from = startMs + offsetSec * 1000;
    const to = from + 1000;
    const inBucket = requests.filter(
      (request) => request.startMs >= from && request.startMs < to,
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

    let status: VitalBucket["status"] = "healthy";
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
    } else if (
      requestCount === 0 &&
      vitals[offsetSec - 1]?.status === "flatline"
    ) {
      status = "flatline";
    }

    vitals.push({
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

  return vitals;
}

function unifiedDiff(oldText: string, newText: string, path: string): string {
  const oldLines = oldText.split(/\r?\n/);
  const newLines = newText.split(/\r?\n/);

  if (oldText === newText) {
    return `--- a/${path}\n+++ b/${path}\n# No changes`;
  }

  const n = oldLines.length;
  const m = newLines.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] =
        oldLines[i] === newLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const operations: { type: " " | "+" | "-"; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && oldLines[i] === newLines[j]) {
      operations.push({ type: " ", text: oldLines[i] });
      i += 1;
      j += 1;
    } else if (j < m && (i === n || dp[i][j + 1] >= dp[i + 1][j])) {
      operations.push({ type: "+", text: newLines[j] });
      j += 1;
    } else {
      operations.push({ type: "-", text: oldLines[i] });
      i += 1;
    }
  }

  const body = operations
    .map((operation) => `${operation.type} ${operation.text}`)
    .join("\n");

  return `--- a/${path}\n+++ b/${path}\n@@ -1,${n} +1,${m} @@\n${body}`;
}

export function simulateTransplant(
  session: AutopsySession,
  patchedConfigYaml: string,
): TransplantResult {
  const originalConfigYaml =
    session.organs.find((organ) => organ.type === "config")?.content ?? "";

  let originalConfig: unknown = {};
  let patchedConfig: unknown = {};
  try {
    originalConfig = loadYaml(originalConfigYaml) ?? {};
  } catch {
    originalConfig = {};
  }
  try {
    patchedConfig = loadYaml(patchedConfigYaml) ?? {};
  } catch {
    patchedConfig = {};
  }

  const poolBefore = findNumber(originalConfig, ["pool_size"]) ?? 3;
  const hasPoolModel =
    findNumber(originalConfig, ["pool_size"]) !== undefined ||
    findNumber(patchedConfig, ["pool_size"]) !== undefined;
  const poolAfter = hasPoolModel
    ? (findNumber(patchedConfig, ["pool_size"]) ?? poolBefore)
    : 64;
  const timeoutAfter =
    findNumber(patchedConfig, ["timeout_ms"]) ??
    findNumber(originalConfig, ["timeout_ms"]) ??
    1500;
  const retryBackoffAfter = (
    findString(patchedConfig, ["retry_backoff"]) ?? "none"
  ).toLowerCase();
  const maxRetriesAfter =
    findNumber(patchedConfig, ["max_retries"]) ?? 50;
  const retryFixed =
    ["exponential", "exp", "jitter", "exponential_jitter"].includes(
      retryBackoffAfter,
    ) || maxRetriesAfter <= 5;

  const originAfter = findString(patchedConfig, [
    "access-control-allow-origin",
    "allow_origin",
    "allowed_origin",
  ]);
  const credentialsAfter = findBoolean(patchedConfig, [
    "allow_credentials",
    "allowcredentials",
  ]);
  const corsFixed =
    (originAfter !== undefined && originAfter !== "*") ||
    credentialsAfter === false;

  const stripTokens =
    findBoolean(patchedConfig, ["strip_query_tokens"]) === true ||
    findBoolean(patchedConfig, ["accept_token_from_query"]) === false;

  const requests = [...session.requests].sort(
    (a, b) =>
      a.startedAtEpochMs - b.startedAtEpochMs || a.id.localeCompare(b.id),
  );

  // Retry model first (it can remove requests), then the connection queue.
  const retryAdjusted = simulateRetries(requests, retryFixed);
  const simulatedRequests = simulateQueue(
    retryAdjusted.map((request, index) => ({
      id: `sim-${index}`,
      organFileId: "transplant",
      entryIndex: index,
      method: request.method,
      url: request.path,
      host: "simulated",
      path: request.path,
      queryString: {},
      status: request.status,
      statusText: "",
      startedAt: new Date(request.startMs).toISOString(),
      startedAtEpochMs: request.startMs,
      durationMs: request.durationMs,
      requestHeaders: {},
      responseHeaders: {},
      tags: [],
    })),
    poolAfter,
    timeoutAfter,
  );

  const afterRequests = simulatedRequests;

  const errorsBefore = requests.filter((request) => request.status >= 500)
    .length;
  const errorsAfter = afterRequests.filter((request) => request.status >= 500)
    .length;
  const p95BeforeMs = percentile(
    requests.map((request) => request.durationMs),
    95,
  );
  const p95AfterMs = percentile(
    afterRequests.map((request) => request.durationMs),
    95,
  );

  const leaksBefore = session.redactions.length;
  let leaksAfter = leaksBefore;
  if (stripTokens) {
    leaksAfter = Math.min(leaksAfter, Math.round(leaksBefore * 0.2));
  }
  if (corsFixed) {
    leaksAfter = Math.min(leaksAfter, Math.round(leaksBefore * 0.75));
  }

  const survivalBefore = survivalScore(
    errorsBefore,
    requests.length,
    p95BeforeMs,
  );
  const survivalAfter = survivalScore(
    errorsAfter,
    Math.max(1, afterRequests.length),
    p95AfterMs,
  );

  const simulatedVitals = buildVitals(session, afterRequests);
  const gitDiff = unifiedDiff(originalConfigYaml, patchedConfigYaml, "config.yaml");

  const summary = `Pool ${poolBefore}→${poolAfter}, timeout ${timeoutAfter}ms, retries ${retryBackoffAfter}/${maxRetriesAfter}: ${errorsBefore}→${errorsAfter} 5xx, p95 ${p95BeforeMs}ms→${p95AfterMs}ms.`;

  return {
    simulatedVitals,
    errorsBefore,
    errorsAfter,
    p95BeforeMs,
    p95AfterMs,
    leaksBefore,
    leaksAfter,
    survivalBefore,
    survivalAfter,
    gitDiff,
    patchedConfig: patchedConfigYaml,
    summary,
  };
}

/** Build a deterministic recommended patch for the active incident. */
export function buildRecommendedPatch(session: AutopsySession): string {
  const originalText =
    session.organs.find((organ) => organ.type === "config")?.content ?? "";

  let config: Record<string, unknown> = {};
  try {
    config = asRecord(loadYaml(originalText)) ?? {};
  } catch {
    config = {};
  }

  const clone = JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
  const seen = {
    pool: false,
    timeout: false,
    retry: false,
    maxRetries: false,
  };

  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const record = asRecord(node);
    if (!record) return;
    for (const [key, value] of Object.entries(record)) {
      const lower = key.toLowerCase();
      if (lower === "pool_size") {
        record[key] = 25;
        seen.pool = true;
      } else if (lower === "timeout_ms") {
        record[key] = 5000;
        seen.timeout = true;
      } else if (lower === "retry_backoff") {
        record[key] = "exponential";
        seen.retry = true;
      } else if (lower === "max_retries") {
        record[key] = 5;
        seen.maxRetries = true;
      } else if (lower === "access-control-allow-origin") {
        record[key] = "https://portal.example.com";
      } else if (lower === "allow_credentials") {
        record[key] = false;
      } else if (lower === "accept_token_from_query") {
        record[key] = false;
      } else if (lower === "log_tokens") {
        record[key] = false;
      }
      visit(value);
    }
  };
  visit(clone);

  if (!seen.pool && !seen.timeout && !seen.retry && !seen.maxRetries) {
    // Empty or single-file sessions still get a useful surgical starting point.
    clone.database = {
      pool_size: 25,
      timeout_ms: 5000,
    };
    clone.client = {
      retry_backoff: "exponential",
      max_retries: 5,
    };
  }

  return dumpYaml(clone, { lineWidth: 120 });
}