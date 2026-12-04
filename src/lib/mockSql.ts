/**
 * Temporary in-browser SQLite adapter used until src/engine is available.
 *
 * The read-only guard mirrors the SQL sandbox invariant: SELECT / WITH /
 * PRAGMA table_info / EXPLAIN only, with mutating keywords rejected before
 * the statement ever reaches sql.js.
 */
import type { Database, SqlJsStatic } from "sql.js";

import type { AutopsySession, SqlQueryResult } from "@/types/engine";

let sqlStaticPromise: Promise<SqlJsStatic> | null = null;
const databaseCache = new Map<string, Database>();

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function loadSqlStatic(): Promise<SqlJsStatic> {
  if (!sqlStaticPromise) {
    sqlStaticPromise = (async () => {
      const sqlModule = await import("sql.js");
      const initSqlJs = sqlModule.default;
      return initSqlJs({ locateFile: () => "/sql-wasm.wasm" });
    })();
  }
  return sqlStaticPromise;
}

const SCHEMA = `
CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  organ_file_id TEXT,
  request_id TEXT,
  method TEXT,
  url TEXT,
  host TEXT,
  path TEXT,
  status INTEGER,
  status_text TEXT,
  started_at TEXT,
  started_at_epoch_ms REAL,
  duration_ms REAL,
  request_headers TEXT,
  response_headers TEXT,
  request_body TEXT,
  response_body TEXT,
  response_mime_type TEXT,
  tags TEXT
);
CREATE TABLE logs (
  id TEXT PRIMARY KEY,
  organ_file_id TEXT,
  line_number INTEGER,
  epoch_ms REAL,
  timestamp TEXT,
  level TEXT,
  service TEXT,
  message TEXT,
  request_id TEXT,
  method TEXT,
  path TEXT,
  status INTEGER,
  duration_ms REAL,
  fields TEXT,
  raw TEXT
);
CREATE TABLE sutures (
  id TEXT PRIMARY KEY,
  request_id TEXT,
  log_ids TEXT,
  confidence REAL,
  matched_on TEXT,
  time_delta_ms REAL,
  rationale TEXT
);
CREATE TABLE anomalies (
  id TEXT PRIMARY KEY,
  detector TEXT,
  kind TEXT,
  severity TEXT,
  title TEXT,
  summary TEXT,
  start_epoch_ms REAL,
  end_epoch_ms REAL,
  request_ids TEXT,
  log_ids TEXT,
  config_finding_ids TEXT,
  evidence TEXT,
  recommendation TEXT,
  confidence REAL
);
CREATE TABLE config_findings (
  id TEXT PRIMARY KEY,
  organ_file_id TEXT,
  path TEXT,
  key TEXT,
  value TEXT,
  line INTEGER,
  rule_id TEXT,
  severity TEXT,
  title TEXT,
  description TEXT,
  recommendation TEXT
);
CREATE INDEX idx_requests_request_id ON requests(request_id);
CREATE INDEX idx_requests_status ON requests(status);
CREATE INDEX idx_logs_request_id ON logs(request_id);
CREATE INDEX idx_logs_epoch_ms ON logs(epoch_ms);
`;

function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

function buildDatabase(SQL: SqlJsStatic, session: AutopsySession): Database {
  const db = new SQL.Database();
  db.run(SCHEMA);
  db.run("BEGIN TRANSACTION;");

  const insert = (statement: string, params: (string | number | null)[]) => {
    const prepared = db.prepare(statement);
    try {
      prepared.run(params);
    } finally {
      prepared.free();
    }
  };

  for (const request of session.requests) {
    insert(
      `INSERT INTO requests (
        id, organ_file_id, request_id, method, url, host, path, status,
        status_text, started_at, started_at_epoch_ms, duration_ms,
        request_headers, response_headers, request_body, response_body,
        response_mime_type, tags
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        request.id,
        request.organFileId,
        request.requestId ?? null,
        request.method,
        request.url,
        request.host,
        request.path,
        request.status,
        request.statusText,
        request.startedAt,
        request.startedAtEpochMs,
        request.durationMs,
        json(request.requestHeaders),
        json(request.responseHeaders),
        request.requestBody ?? null,
        request.responseBody ?? null,
        request.responseMimeType ?? null,
        json(request.tags),
      ],
    );
  }

  for (const log of session.logs) {
    insert(
      `INSERT INTO logs (
        id, organ_file_id, line_number, epoch_ms, timestamp, level, service,
        message, request_id, method, path, status, duration_ms, fields, raw
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        log.id,
        log.organFileId,
        log.lineNumber,
        log.epochMs,
        log.timestamp,
        log.level,
        log.service ?? null,
        log.message,
        log.requestId ?? null,
        log.method ?? null,
        log.path ?? null,
        log.status ?? null,
        log.durationMs ?? null,
        json(log.fields),
        log.raw,
      ],
    );
  }

  for (const suture of session.sutures) {
    insert(
      `INSERT INTO sutures (
        id, request_id, log_ids, confidence, matched_on, time_delta_ms, rationale
      ) VALUES (?, ?, ?, ?, ?, ?, ?);`,
      [
        suture.id,
        suture.requestId,
        json(suture.logIds),
        suture.confidence,
        json(suture.matchedOn),
        suture.timeDeltaMs,
        suture.rationale,
      ],
    );
  }

  for (const anomaly of session.anomalies) {
    insert(
      `INSERT INTO anomalies (
        id, detector, kind, severity, title, summary, start_epoch_ms,
        end_epoch_ms, request_ids, log_ids, config_finding_ids, evidence,
        recommendation, confidence
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        anomaly.id,
        anomaly.detector,
        anomaly.kind,
        anomaly.severity,
        anomaly.title,
        anomaly.summary,
        anomaly.window.startEpochMs,
        anomaly.window.endEpochMs,
        json(anomaly.requestIds),
        json(anomaly.logIds),
        json(anomaly.configFindingIds),
        json(anomaly.evidence),
        anomaly.recommendation,
        anomaly.confidence,
      ],
    );
  }

  for (const finding of session.configFindings) {
    insert(
      `INSERT INTO config_findings (
        id, organ_file_id, path, key, value, line, rule_id, severity, title,
        description, recommendation
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        finding.id,
        finding.organFileId,
        finding.path,
        finding.key,
        finding.value === null || finding.value === undefined
          ? null
          : String(finding.value),
        finding.line ?? null,
        finding.ruleId,
        finding.severity,
        finding.title,
        finding.description,
        finding.recommendation,
      ],
    );
  }

  db.run("COMMIT;");
  return db;
}

export function dropSessionDatabase(sessionId: string): void {
  const db = databaseCache.get(sessionId);
  if (db) {
    db.close();
    databaseCache.delete(sessionId);
  }
}

export function validateReadOnlySql(sql: string): string | null {
  const stripped = sql
    .replace(/--.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .trim();

  if (!stripped) {
    return "Enter a SELECT, WITH, PRAGMA table_info, or EXPLAIN query.";
  }

  const singleStatement = stripped.replace(/;\s*$/, "");
  if (singleStatement.includes(";")) {
    return "READ-ONLY VIOLATION: multiple statements are not permitted. Run one query at a time.";
  }

  const firstKeyword = singleStatement.split(/\s+/)[0]?.toUpperCase() ?? "";
  const allowed = ["SELECT", "WITH", "PRAGMA", "EXPLAIN"];
  if (!allowed.includes(firstKeyword)) {
    return `READ-ONLY VIOLATION: ${firstKeyword || "statement"} is blocked. Only SELECT, WITH, PRAGMA table_info, and EXPLAIN are allowed.`;
  }

  if (
    firstKeyword === "PRAGMA" &&
    !/^PRAGMA\s+table_info\s*\(/i.test(singleStatement)
  ) {
    return "READ-ONLY VIOLATION: only PRAGMA table_info(table_name) is permitted.";
  }

  const withoutStrings = singleStatement
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
  const forbidden =
    /\b(DROP|DELETE|UPDATE|INSERT|ALTER|ATTACH|DETACH|CREATE|VACUUM|REPLACE|REINDEX|TRIGGER)\b/i;
  if (forbidden.test(withoutStrings)) {
    return "READ-ONLY VIOLATION: mutating keywords (DROP, DELETE, UPDATE, INSERT, ALTER, CREATE, …) are blocked by the SQL sandbox.";
  }

  return null;
}

function normalizeCell(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "string") return value;
  if (value instanceof Uint8Array) return `[BLOB ${value.byteLength} bytes]`;
  return String(value);
}

export async function runReadOnlySql(
  session: AutopsySession,
  sql: string,
): Promise<SqlQueryResult> {
  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  const guardError = validateReadOnlySql(sql);
  if (guardError) {
    return {
      columns: [],
      rows: [],
      rowCount: 0,
      elapsedMs: 0,
      error: guardError,
    };
  }

  if (typeof window === "undefined") {
    return {
      columns: [],
      rows: [],
      rowCount: 0,
      elapsedMs: 0,
      error: "The WASM SQLite console runs in the browser. Open the app to execute queries.",
    };
  }

  try {
    let db = databaseCache.get(session.sessionId);
    if (!db) {
      const SQL = await loadSqlStatic();
      db = buildDatabase(SQL, session);
      databaseCache.set(session.sessionId, db);
    }

    const results = db.exec(sql);
    const first = results[0];
    const columns = first?.columns ?? [];
    const rows = (first?.values ?? []).map((row) =>
      row.map((cell) => normalizeCell(cell)),
    );
    const elapsedMs =
      Math.round(
        ((typeof performance !== "undefined" ? performance.now() : Date.now()) -
          startedAt) *
          100,
      ) / 100;

    return { columns, rows, rowCount: rows.length, elapsedMs };
  } catch (error) {
    return {
      columns: [],
      rows: [],
      rowCount: 0,
      elapsedMs:
        Math.round(
          ((typeof performance !== "undefined"
            ? performance.now()
            : Date.now()) -
            startedAt) *
            100,
        ) / 100,
      error: `SQL error: ${errorMessage(error)}`,
    };
  }
}