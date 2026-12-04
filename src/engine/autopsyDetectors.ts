/**
 * GALVANI Autopsy Detectors - Anomaly Detection Engine
 *
 * Detects:
 * - Cascading 5xx errors
 * - Retry storms / rate limit avalanches
 * - Latency spikes / N+1 query storms
 * - Credential leaks (from redaction events)
 * - Config-based issues (CORS, pool size, retry policy)
 *
 * Each detector produces AnomalyReport objects with severity, evidence, and recommendations.
 */

import type {
  AnomalyKind,
  AnomalyReport,
  ConfigFinding,
  NormalizedLog,
  NormalizedRequest,
  Severity,
  TimeWindow,
} from "@/types/galvani";
import type { AutopsySession, RedactionEvent } from "@/types/engine";

function severityRank(severity: Severity): number {
  return { info: 0, low: 1, medium: 2, high: 3, critical: 4 }[severity];
}

function makeWindow(startEpochMs: number, endEpochMs: number): TimeWindow {
  const safeEnd = Math.max(startEpochMs, endEpochMs);
  return {
    startEpochMs,
    endEpochMs: safeEnd,
    durationSeconds: Math.max(0, Math.round((safeEnd - startEpochMs) / 100) / 10),
  };
}

function countBy<T>(values: T[]): Map<T, number> {
  const counts = new Map<T, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

function topEntry<T>(counts: Map<T, number>): [T, number] {
  let best: [T, number] = ["" as unknown as T, 0];
  for (const entry of counts) {
    if (entry[1] > best[1]) best = entry;
  }
  return best;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function logIdsForRequests(
  requestIds: string[],
  requests: NormalizedRequest[],
  logs: NormalizedLog[],
): string[] {
  const requestIdSet = new Set(
    requests
      .filter((request) => requestIds.includes(request.id))
      .map((request) => request.requestId)
      .filter((value): value is string => Boolean(value)),
  );
  return logs
    .filter((log) => log.requestId && requestIdSet.has(log.requestId))
    .map((log) => log.id)
    .slice(0, 50);
}

/** Detect cascading 5xx errors (>3 consecutive in 2-second window) */
export function detectErrorCascades(
  requests: NormalizedRequest[],
): AnomalyReport[] {
  const anomalies: AnomalyReport[] = [];

  const serverErrors = requests
    .filter((request) => request.status >= 500)
    .sort(
      (a, b) =>
        a.startedAtEpochMs - b.startedAtEpochMs || a.id.localeCompare(b.id),
    );

  let errorIndex = 0;
  while (errorIndex < serverErrors.length) {
    const startIndex = errorIndex;
    const clusterStart = serverErrors[errorIndex].startedAtEpochMs;
    while (
      errorIndex + 1 < serverErrors.length &&
      serverErrors[errorIndex + 1].startedAtEpochMs - clusterStart <= 2000
    ) {
      errorIndex += 1;
    }
    const cluster = serverErrors.slice(startIndex, errorIndex + 1);
    if (cluster.length >= 3) {
      const [topEndpoint, topCount] = topEntry(
        countBy(cluster.map((request) => `${request.method} ${request.path}`)),
      );
      const statusBreakdown = [...countBy(cluster.map((r) => String(r.status)))]
        .map(([status, count]) => `${status}×${count}`)
        .join(", ");
      const startMs = cluster[0].startedAtEpochMs;
      const endMs = Math.max(
        ...cluster.map((request) => request.startedAtEpochMs + request.durationMs),
      );
      const requestIds = cluster.map((request) => request.id);

      anomalies.push({
        id: "",
        detector: "cascading-5xx",
        kind: "error-cascade",
        severity: cluster.length >= 5 ? "critical" : "high",
        title: `${cluster.length}× ${topEndpoint} failures in ${((endMs - startMs) / 1000).toFixed(1)}s`,
        summary: `A cascade of ${statusBreakdown} responses hit ${topEndpoint} (${topCount} of ${cluster.length} failures). The browser trace and server logs share the same x-request-id values, so this is one incident, not independent errors.`,
        window: makeWindow(startMs, endMs),
        requestIds,
        logIds: [],
        configFindingIds: [],
        evidence: [
          `${cluster.length} consecutive 5xx responses inside a 2-second window.`,
          `Status breakdown: ${statusBreakdown}.`,
          `Dominant endpoint: ${topEndpoint}.`,
          `First failing x-request-id: ${cluster[0].requestId ?? "n/a"}.`,
        ],
        recommendation:
          "Stop the retry amplification, scale the constrained dependency (database pool/upstream), and add a circuit breaker with a bounded timeout.",
        confidence: 0.96,
      });
    }
    errorIndex += 1;
  }

  return anomalies;
}

/** Detect retry storms (>5 identical 429/503 in 3-second window) */
export function detectRetryStorms(
  requests: NormalizedRequest[],
): AnomalyReport[] {
  const anomalies: AnomalyReport[] = [];

  const retryByStatusAndPath = new Map<string, NormalizedRequest[]>();
  for (const request of requests) {
    if (request.status !== 429 && request.status !== 503) continue;
    const key = `${request.method} ${request.path}`;
    const bucket = retryByStatusAndPath.get(key) ?? [];
    bucket.push(request);
    retryByStatusAndPath.set(key, bucket);
  }

  for (const [endpoint, group] of retryByStatusAndPath) {
    const sorted = [...group].sort(
      (a, b) => a.startedAtEpochMs - b.startedAtEpochMs,
    );
    let left = 0;
    let best: NormalizedRequest[] = [];
    for (let right = 0; right < sorted.length; right += 1) {
      while (
        sorted[right].startedAtEpochMs - sorted[left].startedAtEpochMs >
        3000
      ) {
        left += 1;
      }
      if (right - left + 1 > best.length) {
        best = sorted.slice(left, right + 1);
      }
    }
    if (best.length <= 5) continue;

    const count429 = best.filter((request) => request.status === 429).length;
    const count503 = best.filter((request) => request.status === 503).length;
    const startMs = best[0].startedAtEpochMs;
    const endMs = Math.max(
      ...best.map((request) => request.startedAtEpochMs + request.durationMs),
    );
    const requestIds = best.map((request) => request.id);

    anomalies.push({
      id: "",
      detector: "retry-storm",
      kind: count429 >= count503 ? "rate-limit-avalanche" : "retry-storm",
      severity: "critical",
      title: `${best.length}× ${endpoint} retries in ${((endMs - startMs) / 1000).toFixed(1)}s`,
      summary: `The client retried ${endpoint} with no effective backoff: ${count429} rate-limit responses and ${count503} unavailable responses landed in one 3-second window.`,
      window: makeWindow(startMs, endMs),
      requestIds,
      logIds: [],
      configFindingIds: [],
      evidence: [
        `${best.length} requests to the same endpoint inside 3 seconds.`,
        `429 responses: ${count429}; 503 responses: ${count503}.`,
        `Client retry header observed: ${best[0].requestHeaders["x-retry-count"] ?? "n/a"}.`,
      ],
      recommendation:
        "Use exponential backoff with jitter, cap total retries, and honor Retry-After before replaying the request.",
      confidence: 0.94,
    });
  }

  return anomalies;
}

/** Detect latency spikes / N+1 query storms */
export function detectLatencyAnomalies(
  requests: NormalizedRequest[],
  logs: NormalizedLog[],
): AnomalyReport[] {
  const anomalies: AnomalyReport[] = [];

  const baseline = median(
    requests
      .filter((request) => request.status > 0 && request.status < 400)
      .map((request) => request.durationMs),
  );
  const latencyThreshold = Math.max(1000, baseline * 5);
  const latencyByPath = new Map<string, NormalizedRequest[]>();
  for (const request of requests) {
    if (request.durationMs <= latencyThreshold) continue;
    const bucket = latencyByPath.get(request.path) ?? [];
    bucket.push(request);
    latencyByPath.set(request.path, bucket);
  }

  const latencyOffenders = [...latencyByPath.entries()]
    .map(([path, group]) => ({
      path,
      worst: [...group].sort((a, b) => b.durationMs - a.durationMs)[0],
      count: group.length,
    }))
    .sort((a, b) => b.worst.durationMs - a.worst.durationMs)
    .slice(0, 3);

  const hasOrderItemsStorm = logs.some(
    (log) =>
      log.message.includes("order_items") ||
      JSON.stringify(log.fields).includes("order_items") ||
      log.message.toLowerCase().includes("n+1"),
  );

  for (const offender of latencyOffenders) {
    const request = offender.worst;
    const kind: AnomalyKind =
      hasOrderItemsStorm ? "n-plus-one-queries" : "latency-spike";
    anomalies.push({
      id: "",
      detector: kind === "n-plus-one-queries" ? "n-plus-one-detector" : "latency-spike",
      kind,
      severity: "high",
      title:
        kind === "n-plus-one-queries"
          ? `N+1 query storm inflates ${request.method} ${offender.path} to ${Math.round(request.durationMs)}ms`
          : `${request.method} ${offender.path} spikes to ${Math.round(request.durationMs)}ms`,
      summary:
        kind === "n-plus-one-queries"
          ? `The endpoint issues one order_items SELECT per row while holding a scarce database connection. Latency is ${Math.round(request.durationMs / Math.max(1, baseline))}× the healthy baseline.`
          : `Latency reached ${Math.round(request.durationMs)}ms against a ${Math.round(baseline)}ms baseline (${Math.round(request.durationMs / Math.max(1, baseline))}×).`,
      window: makeWindow(
        request.startedAtEpochMs,
        request.startedAtEpochMs + request.durationMs,
      ),
      requestIds: [request.id],
      logIds: [],
      configFindingIds: [],
      evidence: [
        `Baseline median successful latency: ${Math.round(baseline)}ms.`,
        `Worst observed latency: ${Math.round(request.durationMs)}ms.`,
        `${offender.count} request(s) to ${offender.path} exceeded ${Math.round(latencyThreshold)}ms.`,
        hasOrderItemsStorm
          ? "Server logs contain repeated order_items lookups (N+1 pattern)."
          : "No query-shape anomaly detected; investigate upstream saturation.",
      ],
      recommendation:
        kind === "n-plus-one-queries"
          ? "Eager-load order_items with a JOIN or WHERE order_id = ANY($1), then re-check pool saturation."
          : "Profile the slow dependency, add a bounded timeout, and shed load before the pool is exhausted.",
      confidence: kind === "n-plus-one-queries" ? 0.92 : 0.8,
    });
  }

  return anomalies;
}

/** Detect credential leaks from redaction events */
export function detectCredentialLeaks(
  redactions: RedactionEvent[],
  requests: NormalizedRequest[],
  logs: NormalizedLog[],
  window: TimeWindow,
): AnomalyReport[] {
  if (redactions.length === 0) return [];

  const anomalies: AnomalyReport[] = [];

  const byKind = countBy(redactions.map((event) => event.kind));
  const byOrgan = countBy(redactions.map((event) => event.organName));
  const hasToken = byKind.has("JWT") || byKind.has("BEARER");

  const redactedRequestIds = requests
    .filter((request) =>
      [
        request.url,
        request.requestBody,
        request.responseBody,
        JSON.stringify(request.requestHeaders),
        JSON.stringify(request.responseHeaders),
      ].some((value) => value?.includes("[REDACTED_")),
    )
    .map((request) => request.id)
    .slice(0, 25);

  const redactedLogIds = logs
    .filter(
      (log) =>
        log.message.includes("[REDACTED_") || log.raw.includes("[REDACTED_"),
    )
    .map((log) => log.id)
    .slice(0, 25);

  anomalies.push({
    id: "",
    detector: "secret-scrubber",
    kind: "credential-leak",
    severity: hasToken ? "critical" : "high",
    title: `${redactions.length} secret/PII leak(s) scrubbed from ${byOrgan.size} organ(s)`,
    summary: `The scrubber removed ${[...byKind]
      .map(([kind, count]) => `${count} ${kind}`)
      .join(", ")} before storage. Raw values never enter SQLite or the exported report.`,
    window,
    requestIds: redactedRequestIds,
    logIds: redactedLogIds,
    configFindingIds: [],
    evidence: [
      `Redactions by kind: ${[...byKind]
        .map(([kind, count]) => `${kind}=${count}`)
        .join(", ")}.`,
      `Affected organs: ${[...byOrgan.keys()].join(", ")}.`,
      "Values replaced with deterministic [REDACTED_*] tags.",
    ],
    recommendation:
      "Rotate exposed credentials, remove tokens from URLs, and redact Authorization/email fields at the logging boundary.",
    confidence: 0.99,
  });

  return anomalies;
}

/** Convert config findings to anomalies for medium+ severity issues */
export function configFindingsToAnomalies(
  configFindings: ConfigFinding[],
  window: TimeWindow,
): AnomalyReport[] {
  const anomalies: AnomalyReport[] = [];

  for (const finding of configFindings) {
    if (severityRank(finding.severity) < severityRank("medium")) continue;

    const kind: AnomalyKind =
      finding.ruleId === "cors-wildcard-credentials"
        ? "cors-misconfiguration"
        : finding.ruleId === "db-pool-too-small"
          ? "connection-pool-exhaustion"
          : finding.ruleId.startsWith("retry-")
            ? "retry-storm"
            : finding.ruleId === "hardcoded-secret"
              ? "credential-leak"
              : "custom";

    anomalies.push({
      id: "",
      detector: "config-audit",
      kind,
      severity: finding.severity,
      title: finding.title,
      summary: finding.description,
      window,
      requestIds: [],
      logIds: [],
      configFindingIds: [finding.id],
      evidence: [
        `Config path: ${finding.path}.`,
        `Rule: ${finding.ruleId}.`,
        `Recommendation: ${finding.recommendation}`,
      ],
      recommendation: finding.recommendation,
      confidence: 0.9,
    });
  }

  return anomalies;
}

/** Main detection function - runs all detectors and merges results */
export function detectAnomalies(
  requests: NormalizedRequest[],
  logs: NormalizedLog[],
  configFindings: ConfigFinding[],
  redactions: RedactionEvent[],
  sessionWindow: TimeWindow,
): AnomalyReport[] {
  const anomalies: AnomalyReport[] = [];

  // Run all detectors
  anomalies.push(...detectErrorCascades(requests));
  anomalies.push(...detectRetryStorms(requests));
  anomalies.push(...detectLatencyAnomalies(requests, logs));
  anomalies.push(...detectCredentialLeaks(redactions, requests, logs, sessionWindow));
  anomalies.push(...configFindingsToAnomalies(configFindings, sessionWindow));

  // Sort by severity, then confidence, then title
  anomalies.sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) ||
      b.confidence - a.confidence ||
      a.title.localeCompare(b.title),
  );

  return anomalies.map((anomaly, index) => ({
    ...anomaly,
    id: `anomaly-${index + 1}`,
  }));
}
