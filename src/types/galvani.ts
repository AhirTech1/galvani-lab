/**
 * GALVANI shared domain types.
 *
 * These interfaces are the contract between the pure parsers (src/parsers),
 * the Suture/anomaly engine (src/engine), and the Operating Table UI
 * (src/components). They intentionally carry both ISO-8601 and epoch-ms
 * representations because cadavers mix "Z", "+05:30", and epoch timestamps.
 */

/** Severity used by config findings and anomaly reports. */
export type Severity = "info" | "low" | "medium" | "high" | "critical";

/** Coarse organ category: network trace, server stream, or configuration. */
export type OrganFileType = "har" | "log" | "config";

/** Concrete format sniffed by the parser layer. */
export type OrganFileFormat =
  | "har"
  | "jsonl"
  | "nginx"
  | "apache"
  | "yaml"
  | "json"
  | "unknown";

/** A file dropped onto (or pre-loaded onto) the Operating Table. */
export interface OrganFile {
  id: string;
  name: string;
  type: OrganFileType;
  format: OrganFileFormat;
  sizeBytes: number;
  /** Raw text content. GALVANI is 100% client-side, so this stays in memory. */
  content: string;
  /** ISO-8601 timestamp for when the organ was added to the table. */
  addedAt: string;
  source: "upload" | "cadaver";
  cadaverId?: string;
}

/** Browser-style timing breakdown (all values in milliseconds). */
export interface RequestTimings {
  blockedMs?: number;
  dnsMs?: number;
  connectMs?: number;
  sslMs?: number;
  sendMs: number;
  waitMs: number;
  receiveMs: number;
}

/** A single HAR entry normalized into a storage/query friendly shape. */
export interface NormalizedRequest {
  id: string;
  organFileId: string;
  /** Zero-based position of the entry inside the original HAR log. */
  entryIndex: number;
  /** Correlation id extracted from x-request-id headers, when present. */
  requestId?: string;
  method: string;
  url: string;
  scheme?: string;
  host: string;
  path: string;
  queryString: Record<string, string>;
  httpVersion?: string;
  status: number;
  statusText: string;
  /** Request start as ISO-8601 (original offset preserved when possible). */
  startedAt: string;
  /** Request start normalized to epoch milliseconds (UTC). */
  startedAtEpochMs: number;
  /** Total request duration in milliseconds (HAR `time`). */
  durationMs: number;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  requestBody?: string;
  responseBody?: string;
  responseMimeType?: string;
  responseSizeBytes?: number;
  serverIpAddress?: string;
  timings?: RequestTimings;
  tags: string[];
}

export type LogLevel =
  | "trace"
  | "debug"
  | "info"
  | "warn"
  | "error"
  | "fatal"
  | "unknown";

/** A normalized server log line (JSONL/structured or Nginx/Apache style). */
export interface NormalizedLog {
  id: string;
  organFileId: string;
  lineNumber: number;
  /** Parsed epoch milliseconds; null when the line had no usable timestamp. */
  epochMs: number | null;
  /** Parsed timestamp as ISO-8601; null when the line had no usable timestamp. */
  timestamp: string | null;
  /** Original timestamp token exactly as it appeared in the raw line. */
  rawTimestamp: string | number | null;
  level: LogLevel;
  service?: string;
  message: string;
  /** Correlation id extracted from x-request-id / requestId fields. */
  requestId?: string;
  method?: string;
  path?: string;
  status?: number;
  durationMs?: number;
  /** Structured fields that were not promoted to first-class columns. */
  fields: Record<string, unknown>;
  /** Original unparsed line, kept for evidence and replay. */
  raw: string;
}

/** A deterministic rule hit against a YAML/JSON configuration organ. */
export interface ConfigFinding {
  id: string;
  organFileId: string;
  /** Dot/bracket path to the offending key, e.g. `database.pool_size`. */
  path: string;
  key: string;
  value: unknown;
  line?: number;
  ruleId: string;
  severity: Severity;
  title: string;
  description: string;
  recommendation: string;
}

/** How a Suture link was established between a request and log line(s). */
export type SutureMatchKind =
  | "request-id"
  | "timestamp"
  | "endpoint"
  | "status"
  | "composite";

/** A correlation thread stitching one browser request to server log lines. */
export interface SutureLink {
  id: string;
  /** NormalizedRequest.id this thread belongs to. */
  requestId: string;
  /** NormalizedLog.id values stitched to the request. */
  logIds: string[];
  /** 0..1 confidence score produced by the correlation engine. */
  confidence: number;
  matchedOn: SutureMatchKind[];
  /** Absolute delta between request start and nearest log timestamp (ms). */
  timeDeltaMs: number;
  rationale: string;
}

export type AnomalyKind =
  | "latency-spike"
  | "timeout-cascade"
  | "error-cascade"
  | "connection-pool-exhaustion"
  | "n-plus-one-queries"
  | "credential-leak"
  | "cors-misconfiguration"
  | "retry-storm"
  | "rate-limit-avalanche"
  | "custom";

/** Inclusive incident window in epoch milliseconds. */
export interface TimeWindow {
  startEpochMs: number;
  endEpochMs: number;
  durationSeconds: number;
}

/** A deterministic anomaly detector result, ready for the report/ECG UI. */
export interface AnomalyReport {
  id: string;
  detector: string;
  kind: AnomalyKind;
  severity: Severity;
  title: string;
  summary: string;
  window: TimeWindow;
  requestIds: string[];
  logIds: string[];
  configFindingIds: string[];
  /** Human-readable evidence bullets for the Markdown postmortem. */
  evidence: string[];
  recommendation: string;
  /** 0..1 confidence score produced by the detector. */
  confidence: number;
}

/** Paths to the three organs that make up a pre-loaded cadaver. */
export interface CadaverFileSet {
  har: string;
  logs: string;
  config: string;
}

/**
 * A pre-loaded incident bundle. Manifest entries only populate the metadata
 * fields; the loader hydrates organs/requests/logs/findings on demand.
 */
export interface CadaverBundle {
  id: string;
  name: string;
  description: string;
  severity: Severity;
  tags: string[];
  rootCause: string;
  window: TimeWindow;
  files: CadaverFileSet;
  organs?: OrganFile[];
  requests?: NormalizedRequest[];
  logs?: NormalizedLog[];
  configFindings?: ConfigFinding[];
  sutures?: SutureLink[];
  anomalies?: AnomalyReport[];
}

/** Shape of public/cadavers/index.json. */
export interface CadaverManifest {
  version: number;
  generatedAt: string;
  cadavers: CadaverBundle[];
}

export const CADAVER_IDS = [
  "black-friday-collapse",
  "phantom-token-leak",
  "retry-storm",
] as const;

export type CadaverId = (typeof CADAVER_IDS)[number];