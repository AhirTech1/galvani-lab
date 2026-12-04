/**
 * GALVANI engine contract.
 *
 * Shared shapes produced by the Suture/anomaly engine and consumed by the
 * Operating Table UI, the WASM SQLite console, and the postmortem exporter.
 */
import type {
  AnomalyReport,
  ConfigFinding,
  NormalizedLog,
  NormalizedRequest,
  OrganFile,
  SutureLink,
} from "./galvani";

/** One second of ECG/telemetry data derived from the sutured timeline. */
export interface VitalBucket {
  epochSec: number;
  offsetSec: number;
  avgLatencyMs: number;
  requestCount: number;
  error5xxCount: number;
  rateLimit429Count: number;
  bpm: number;
  status: "healthy" | "tachycardia" | "flatline";
}

/** A single secret/PII match scrubbed before data enters SQLite or reports. */
export interface RedactionEvent {
  organName: string;
  kind: "JWT" | "BEARER" | "SECRET" | "EMAIL";
  location: string;
  line?: number;
}

/** Fully hydrated, scrubbed result of dropping organs on the table. */
export interface AutopsySession {
  sessionId: string;
  organs: OrganFile[];
  requests: NormalizedRequest[];
  logs: NormalizedLog[];
  configFindings: ConfigFinding[];
  sutures: SutureLink[];
  anomalies: AnomalyReport[];
  redactions: RedactionEvent[];
  vitals: VitalBucket[];
  warnings: string[];
  stats: {
    totalRequests: number;
    totalLogs: number;
    totalSutures: number;
    totalAnomalies: number;
    totalRedactions: number;
    durationSec: number;
  };
}

/** Result of a read-only SQL query against the in-browser WASM database. */
export interface SqlQueryResult {
  columns: string[];
  rows: (string | number | null)[][];
  rowCount: number;
  elapsedMs: number;
  error?: string;
}

/** Deterministic counterfactual output from the Organ Transplant simulator. */
export interface TransplantResult {
  simulatedVitals: VitalBucket[];
  errorsBefore: number;
  errorsAfter: number;
  p95BeforeMs: number;
  p95AfterMs: number;
  leaksBefore: number;
  leaksAfter: number;
  survivalBefore: number;
  survivalAfter: number;
  gitDiff: string;
  patchedConfig: string;
  summary: string;
}

/** Function signatures the UI depends on; the live engine must satisfy these. */
export type IngestOrgans = (
  organs: OrganFile[],
  options?: { sessionId?: string },
) => Promise<AutopsySession>;

export type RunReadOnlySql = (
  session: AutopsySession,
  sql: string,
) => Promise<SqlQueryResult>;

export type GeneratePostmortemMarkdown = (session: AutopsySession) => string;