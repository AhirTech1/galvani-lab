/**
 * GALVANI Live Engine - Organ Ingestion
 *
 * Main entry point that coordinates:
 * 1. Parsing HAR, logs, and config
 * 2. Correlating requests to logs (sutures)
 * 3. Detecting anomalies
 * 4. Building vital signs
 * 5. Redacting PII/secret before storage
 */

import { parseHarFile, parseLogFile, parseConfigFile, scrubString } from "@/parsers";

import type { OrganFile, Severity } from "@/types/galvani";
import type {
  AutopsySession,
  RedactionEvent,
  SqlQueryResult,
  VitalBucket,
} from "@/types/engine";

import {
  buildSutures,
  buildVitals,
  computeWindow,
  detectAnomalies,
  validateReadOnlySql,
  dropSessionDatabase,
  buildDatabase,
  loadSqlStatic,
  runReadOnlySqlImpl,
} from "./index";





/** Parse all organs and aggregate results */
function parseOrgans(organs: OrganFile[]): {
  requests: any[];
  logs: any[];
  configFindings: any[];
  redactions: RedactionEvent[];
  warnings: string[];
} {
  const result = {
    requests: [] as any[],
    logs: [] as any[],
    configFindings: [] as any[],
    redactions: [] as RedactionEvent[],
    warnings: [] as string[],
  };

  for (const organ of organs) {
    try {
      if (organ.type === "har" || organ.format === "har") {
        const { requests, warnings } = parseHarFile(
          organ.content,
          organ.id,
          organ.name,
        );
        result.requests.push(...requests);
        result.warnings.push(...warnings);
      } else if (organ.type === "log") {
        const { logs, warnings, redactions } = parseLogFile(
          organ.content,
          organ.id,
          organ.name,
        );
        result.logs.push(...logs);
        result.warnings.push(...warnings);
        result.redactions.push(...redactions);
      } else if (organ.type === "config") {
        const { findings, warnings, redactions } = parseConfigFile(
          organ.content,
          organ.id,
          organ.name,
        );
        result.configFindings.push(...findings);
        result.warnings.push(...warnings);
        result.redactions.push(...redactions);
      } else {
        result.warnings.push(
          `${organ.name}: unknown organ type "${organ.type}"`,
        );
      }
    } catch (error) {
      // Zero-crash: any error during parsing is caught and recorded as warning
      const errorMessage = error instanceof Error ? error.message : String(error);
      result.warnings.push(`${organ.name}: parser recovered from ${errorMessage}`);
    }
  }

  return result;
}

/** Ingest organs into the forensic session */
export async function ingestOrgans(
  organs: OrganFile[],
  options?: { sessionId?: string },
): Promise<AutopsySession> {
  const sessionId =
    options?.sessionId ??
    `session-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000000).toString(36)}`;

  // Parse all organs (zero-crash)
  const parsed = parseOrgans(organs);

  // Compute time window
  const window = computeWindow(parsed.requests as any, parsed.logs as any);

  // Build sutures (correlations)
  const sutures = buildSutures(parsed.requests as any, parsed.logs as any);

  // Detect anomalies
  const anomalies = detectAnomalies(
    parsed.requests as any,
    parsed.logs as any,
    parsed.configFindings as any,
    parsed.redactions,
    window,
  );

  // Build vital signs
  const vitals = buildVitals(parsed.requests as any, window);

  // Clear any cached database for this session
  // (if there's a previous session with the same ID)
  dropSessionDatabase(sessionId);

  // Build the full session object
  const session: AutopsySession = {
    sessionId,
    organs,
    requests: parsed.requests as any,
    logs: parsed.logs as any,
    configFindings: parsed.configFindings as any,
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

  return session;
}

/** Run a read-only SQL query */
export function runReadOnlySql(
  session: AutopsySession,
  sql: string,
): Promise<SqlQueryResult> {
  return runReadOnlySqlImpl(session, sql);
}


/** Generate Markdown postmortem from session */
export function generatePostmortemMarkdown(session: AutopsySession): string {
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
    const redactionCounts = new Map<string, number>();
    session.redactions.forEach((event) => {
      const key = `${event.organName}::${event.kind}`;
      redactionCounts.set(key, (redactionCounts.get(key) ?? 0) + 1);
    });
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
}
