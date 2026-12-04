/**
 * Temporary deterministic mock engine used until src/engine is implemented.
 * It produces the same AutopsySession / SqlQueryResult / Markdown contract so
 * the UI can be developed and demoed immediately.
 */
import type {
  AnomalyReport,
  ConfigFinding,
  NormalizedLog,
  NormalizedRequest,
  Severity,
  SutureLink,
  TimeWindow,
} from "@/types/galvani";
import type {
  AutopsySession,
  GeneratePostmortemMarkdown,
  IngestOrgans,
  VitalBucket,
} from "@/types/engine";

import { FORENSIC_QUERY_PRESETS } from "./forensicQueries";
import { parseOrgans } from "./mockOrgans";
import { dropSessionDatabase } from "./mockSql";

export { runReadOnlySql } from "./mockSql";

let sessionCounter = 0;

function severityRank(severity: Severity): number {
  return { info: 0, low: 1, medium: 2, high: 3, critical: 4 }[severity];
}

function countBy(values: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

function topEntry(counts: Map<string, number>): [string, number] {
  let best: [string, number] = ["unknown", 0];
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

function makeWindow(startEpochMs: number, endEpochMs: number): TimeWindow {
  const safeEnd = Math.max(startEpochMs, endEpochMs);
  return {
    startEpochMs,
    endEpochMs: safeEnd,
    durationSeconds: Math.max(0, Math.round((safeEnd - startEpochMs) / 100) / 10),
  };
}

function computeWindow(
  requests: NormalizedRequest[],
  logs: NormalizedLog[],
): TimeWindow {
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

function buildSutures(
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
    let matchedOn: SutureLink["matchedOn"] = [];
    let confidence = 0;
    let rationale = "";

    if (request.requestId && logsByRequestId.has(request.requestId)) {
      matches = [...(logsByRequestId.get(request.requestId) ?? [])];
      matchedOn = ["request-id"];
      confidence = 0.99;
      rationale = `Exact x-request-id match (${request.requestId}) across ${matches.length} log line(s).`;
    } else {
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

    matches.sort(
      (a, b) => (a.epochMs ?? 0) - (b.epochMs ?? 0) || a.id.localeCompare(b.id),
    );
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

function detectAnomalies(
  requests: NormalizedRequest[],
  logs: NormalizedLog[],
  configFindings: ConfigFinding[],
  redactions: AutopsySession["redactions"],
  sessionWindow: TimeWindow,
): AnomalyReport[] {
  const anomalies: AnomalyReport[] = [];
  const logIdsForRequests = (requestIds: string[]): string[] => {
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
  };

  // FR7: >3 consecutive 5xx errors inside a 2-second window.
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
        logIds: logIdsForRequests(requestIds),
        configFindingIds: configFindings
          .filter((finding) => finding.ruleId === "db-pool-too-small")
          .map((finding) => finding.id),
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

  // FR7: >5 identical 429/503 request patterns in a 3-second window.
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
      logIds: logIdsForRequests(requestIds),
      configFindingIds: configFindings
        .filter((finding) => finding.ruleId.startsWith("retry-"))
        .map((finding) => finding.id),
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

  // Latency spikes / N+1 storms: >5x baseline and >1s absolute.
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
    const kind = hasOrderItemsStorm ? "n-plus-one-queries" : "latency-spike";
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
      logIds: logIdsForRequests([request.id]),
      configFindingIds: configFindings
        .filter(
          (finding) =>
            finding.ruleId === "db-pool-too-small" ||
            finding.ruleId === "retry-backoff-disabled",
        )
        .map((finding) => finding.id),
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

  // FR7: leaked credentials/PII found by the scrubber.
  if (redactions.length > 0) {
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
      window: sessionWindow,
      requestIds: redactedRequestIds,
      logIds: redactedLogIds,
      configFindingIds: configFindings
        .filter((finding) => finding.ruleId === "hardcoded-secret")
        .map((finding) => finding.id),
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
  }

  // Config findings become ranked causes of death as well.
  for (const finding of configFindings) {
    if (severityRank(finding.severity) < severityRank("medium")) continue;
    const kind: AnomalyReport["kind"] =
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
      window: sessionWindow,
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

function buildVitals(
  requests: NormalizedRequest[],
  window: TimeWindow,
): VitalBucket[] {
  const buckets: VitalBucket[] = [];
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

export const ingestOrgans: IngestOrgans = async (organs, options) => {
  sessionCounter += 1;
  const sessionId =
    options?.sessionId ??
    `session-${Date.now().toString(36)}-${sessionCounter.toString(36)}`;

  const parsed = parseOrgans(organs);
  const window = computeWindow(parsed.requests, parsed.logs);
  const sutures = buildSutures(parsed.requests, parsed.logs);
  const anomalies = detectAnomalies(
    parsed.requests,
    parsed.logs,
    parsed.configFindings,
    parsed.redactions,
    window,
  );
  const vitals = buildVitals(parsed.requests, window);

  dropSessionDatabase(sessionId);

  return {
    sessionId,
    organs,
    requests: parsed.requests,
    logs: parsed.logs,
    configFindings: parsed.configFindings,
    sutures,
    anomalies,
    redactions: parsed.redactions,
    vitals,
    warnings: parsed.warnings,
    stats: {
      totalRequests: parsed.requests.length,
      totalLogs: parsed.logs.length,
      totalSutures: sutures.length,
      totalAnomalies: anomalies.length,
      totalRedactions: parsed.redactions.length,
      durationSec: window.durationSeconds,
    },
  };
};

export const generatePostmortemMarkdown: GeneratePostmortemMarkdown = (
  session,
) => {
  const generatedAt = new Date().toISOString();
  const primary = session.anomalies[0];
  const lines: string[] = [];

  lines.push(`# GALVANI — Autopsy Postmortem`, "");
  lines.push(
    `> Session \`${session.sessionId}\` · Generated ${generatedAt} · 100% local WASM analysis`,
    "",
  );
  lines.push(
    "**No data left the browser.** All secrets and PII were replaced with deterministic `[REDACTED_*]` tags before storage or export.",
    "",
  );

  lines.push("## Executive Summary", "");
  lines.push(
    `- **Organs examined:** ${session.organs.map((organ) => organ.name).join(", ") || "none"}`,
    `- **Incident window:** ${session.stats.durationSec}s`,
    `- **Requests / logs / sutures:** ${session.stats.totalRequests} / ${session.stats.totalLogs} / ${session.stats.totalSutures}`,
    `- **Anomalies:** ${session.stats.totalAnomalies}`,
    `- **Redactions:** ${session.stats.totalRedactions}`,
    "",
  );
  if (primary) {
    lines.push(
      `**Primary cause of death:** ${primary.title} _(${primary.severity.toUpperCase()}, confidence ${(primary.confidence * 100).toFixed(0)}%)_`,
      "",
      primary.summary,
      "",
    );
  }

  lines.push("## Vital Signs Timeline", "");
  lines.push(
    "| Offset (s) | Avg latency (ms) | Requests | 5xx | 429 | BPM | Status |",
    "|---:|---:|---:|---:|---:|---:|:---|",
  );
  for (const bucket of session.vitals) {
    if (bucket.requestCount === 0 && bucket.status === "healthy") continue;
    lines.push(
      `| ${bucket.offsetSec} | ${bucket.avgLatencyMs} | ${bucket.requestCount} | ${bucket.error5xxCount} | ${bucket.rateLimit429Count} | ${bucket.bpm} | ${bucket.status} |`,
    );
  }
  lines.push("");

  lines.push("## Cause of Death", "");
  if (session.anomalies.length === 0) {
    lines.push("No anomalies exceeded the detector thresholds.", "");
  }
  session.anomalies.forEach((anomaly, index) => {
    lines.push(
      `### ${index + 1}. ${anomaly.title}`,
      "",
      `- **Severity:** ${anomaly.severity.toUpperCase()}`,
      `- **Detector:** ${anomaly.detector} (${anomaly.kind})`,
      `- **Confidence:** ${(anomaly.confidence * 100).toFixed(0)}%`,
      `- **Window:** ${new Date(anomaly.window.startEpochMs).toISOString()} → ${new Date(anomaly.window.endEpochMs).toISOString()}`,
      "",
      anomaly.summary,
      "",
      "**Evidence**",
      "",
    );
    for (const item of anomaly.evidence) lines.push(`- ${item}`);
    lines.push("", `**Remediation:** ${anomaly.recommendation}`, "");
  });

  lines.push("## Configuration Findings", "");
  if (session.configFindings.length === 0) {
    lines.push("No risky configuration keys detected.", "");
  }
  for (const finding of session.configFindings) {
    lines.push(
      `- **[${finding.severity.toUpperCase()}] ${finding.title}** — \`${finding.path}\`: ${finding.description} _Fix: ${finding.recommendation}_`,
    );
  }
  lines.push("");

  lines.push("## Redaction Ledger", "");
  if (session.redactions.length === 0) {
    lines.push("No secrets or PII detected in the supplied organs.", "");
  } else {
    const redactionCounts = countBy(
      session.redactions.map((event) => `${event.organName}::${event.kind}`),
    );
    lines.push("| Organ | Kind | Count |", "|:---|:---|---:|");
    for (const [key, count] of redactionCounts) {
      const [organName, kind] = key.split("::");
      lines.push(`| ${organName} | ${kind} | ${count} |`);
    }
    lines.push("");
  }

  lines.push("## Reproducibility: Read-Only SQL", "");
  lines.push(
    "The following queries can be pasted into the WASM SQLite Dissection Console:",
    "",
  );
  for (const preset of FORENSIC_QUERY_PRESETS) {
    lines.push(`### ${preset.label}`, "", "```sql", preset.sql, "```", "");
  }

  if (session.warnings.length > 0) {
    lines.push("## Parser Warnings", "");
    for (const warning of session.warnings) lines.push(`- ${warning}`);
    lines.push("");
  }

  lines.push(
    "---",
    "Generated locally by GALVANI. No backend, no external LLM, no data exfiltration.",
  );

  return lines.join("\n");
};