/** One-click forensic SQL chips shared by the console and postmortem export. */
export interface ForensicQueryPreset {
  id: string;
  label: string;
  description: string;
  sql: string;
}

export const FORENSIC_QUERY_PRESETS: ForensicQueryPreset[] = [
  {
    id: "slowest-endpoints",
    label: "Slowest Endpoints",
    description: "Average/max latency and 5xx counts grouped by route.",
    sql: `SELECT method, path, COUNT(*) AS hits,
       ROUND(AVG(duration_ms), 1) AS avg_ms,
       MAX(duration_ms) AS max_ms,
       SUM(CASE WHEN status >= 500 THEN 1 ELSE 0 END) AS errors
FROM requests
GROUP BY method, path
ORDER BY avg_ms DESC
LIMIT 10;`,
  },
  {
    id: "5xx-cascade",
    label: "5xx Cascade Timeline",
    description: "Every server-error response in chronological order.",
    sql: `SELECT datetime(started_at_epoch_ms / 1000, 'unixepoch') AS utc_time,
       method, path, status, duration_ms, request_id
FROM requests
WHERE status >= 500
ORDER BY started_at_epoch_ms;`,
  },
  {
    id: "leaked-secrets",
    label: "Leaked Secrets & PII",
    description: "Scrubbed evidence from logs and config findings.",
    sql: `SELECT 'log' AS source, level AS severity, message AS evidence
FROM logs
WHERE message LIKE '%[REDACTED_%'
UNION ALL
SELECT 'config' AS source, severity, title || ' — ' || description AS evidence
FROM config_findings
ORDER BY source;`,
  },
  {
    id: "orphaned-requests",
    label: "Orphaned Requests",
    description: "Browser requests with no server-log suture.",
    sql: `SELECT r.method, r.path, r.status, r.request_id, r.started_at
FROM requests r
LEFT JOIN sutures s ON s.request_id = r.id
WHERE s.id IS NULL
ORDER BY r.started_at_epoch_ms
LIMIT 50;`,
  },
  {
    id: "suture-confidence",
    label: "Weakest Sutures",
    description: "Lowest-confidence request/log correlations first.",
    sql: `SELECT request_id, confidence, matched_on, time_delta_ms, rationale
FROM sutures
ORDER BY confidence ASC, time_delta_ms DESC
LIMIT 20;`,
  },
];