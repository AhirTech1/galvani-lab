# GALVANI Core Forensic Engine Design

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                    GALVANI Forensic Engine                   │
├─────────────────────────────────────────────────────────────┤
│  Input Files       →  Parsers Layer       →  Normalized Data │
│  (.har, .log,      │  (src/parsers/)      │  (TypeScript     │
│   .jsonl, .yaml,   │  • harParser.ts      │   interfaces)    │
│   .json)           │  • logParser.ts      │                  │
│                    │  • configParser.ts   │                  │
│                    │  • secretScrubber.ts │                  │
├─────────────────────────────────────────────────────────────┤
│  Normalized Data   →  Suture Engine       →  Correlated      │
│                    │  (src/engine/)       │  Timeline        │
│                    │  • sutureEngine.ts   │  (SutureLink[])  │
│                    │  • wasmDb.ts         │                  │
│                    │  • autopsyDetectors.ts│                 │
├─────────────────────────────────────────────────────────────┤
│  Correlated        →  Analysis & Export   →  Output          │
│  Timeline          │  • generatePostmortem│  • Markdown      │
│                    │    Markdown()        │    report        │
│                    │                      │  • AnomalyReport │
│                    │                      │  • SQL queries   │
└─────────────────────────────────────────────────────────────┘
```

## Data Contracts

### Core Interfaces (`src/types/index.ts`)

```typescript
// File metadata
interface OrganFile {
  id: string;           // UUID v4
  name: string;         // Original filename
  type: 'har' | 'log' | 'jsonl' | 'yaml' | 'json';
  size: number;         // Bytes
  uploadedAt: number;   // UTC epoch ms
}

// Parsed HTTP request from HAR
interface NormalizedRequest {
  id: string;                    // SHA-256 hash of request signature
  harId?: string;                // Original HAR entry ID if present
  requestId?: string;            // x-request-id header value
  timestamp: number;             // UTC epoch milliseconds
  method: string;                // GET, POST, etc.
  url: string;                   // Full URL
  path: string;                  // Normalized path without query
  status: number;                // HTTP status code
  requestHeaders: Record<string, string>;  // Lowercased keys
  responseHeaders: Record<string, string>; // Lowercased keys
  query: Record<string, string>; // Parsed query parameters
  requestBody?: string;          // Scrubbed
  responseBody?: string;         // Scrubbed
  timing: {
    startTime: number;           // Relative to page load
    wait: number;                // Time to first byte
    receive: number;             // Content download
  };
  warnings: string[];            // Parsing warnings
}

// Parsed log entry
interface NormalizedLog {
  id: string;                    // SHA-256 hash of log line
  timestamp: number;             // UTC epoch milliseconds
  level: 'debug' | 'info' | 'warn' | 'error' | 'fatal' | 'unknown';
  message: string;               // Scrubbed log message
  requestId?: string;            // Extracted from structured logs
  raw: string;                   // Original line (scrubbed)
  source: 'jsonl' | 'nginx' | 'plain';
  fields: Record<string, any>;   // Additional structured fields
  warnings: string[];            // Parsing warnings
}

// Configuration security finding
interface ConfigFinding {
  id: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  category: 'security' | 'performance' | 'reliability';
  ruleId: string;                // e.g., 'CORS_WILDCARD_WITH_CREDENTIALS'
  message: string;
  path: string;                  // JSON/YAML path (e.g., '$.cors.origin')
  value?: any;                   // Offending value (scrubbed)
  recommendation: string;
}

// Correlation edge between request and log(s)
interface SutureLink {
  requestId: string;             // NormalizedRequest.id
  logIds: string[];              // Array of NormalizedLog.id
  confidence: number;            // 0-1 match confidence
  matchType: 'requestId' | 'temporal' | 'none';
  temporalDelta?: number;        // ms difference if temporal match
}

// Timeline bucket for vital signs
interface TimelineBucket {
  startTime: number;             // UTC epoch ms (bucket start)
  endTime: number;               // UTC epoch ms (bucket end)
  requestCount: number;
  errorCount: number;            // 4xx + 5xx responses
  avgLatency: number;            // Milliseconds
  maxLatency: number;
  anomalyScore: number;          // 0-1
}

// Detected anomaly
interface AnomalyReport {
  id: string;
  type: 'cascading_5xx' | 'n1_latency_storm' | 'retry_storm' | 
        'pii_leak' | 'insecure_cors' | 'config_risk';
  severity: 'low' | 'medium' | 'high' | 'critical';
  confidence: number;            // 0-1 detection confidence
  startTime: number;             // UTC epoch ms
  endTime: number;
  description: string;
  evidence: {
    requestIds?: string[];
    logIds?: string[];
    configFindingIds?: string[];
    metrics?: Record<string, number>;
  };
  recommendation: string;
}

// Complete incident bundle
interface CadaverBundle {
  id: string;
  name: string;                  // e.g., 'black-friday-collapse'
  description: string;
  createdAt: number;
  requests: NormalizedRequest[];
  logs: NormalizedLog[];
  configFindings: ConfigFinding[];
  sutures: SutureLink[];
  anomalies: AnomalyReport[];
  timeline: TimelineBucket[];
}
```

## Parser Specifications

### `harParser.ts` Contract

**Input**: HAR JSON (HTTP Archive 1.2 spec)
**Output**: `{ requests: NormalizedRequest[], warnings: string[] }`

**Processing Rules**:
1. Extract from `log.entries[]` array
2. Normalize path: remove query string, lowercase
3. Extract `x-request-id` from request/response headers (case-insensitive)
4. Parse query string into key-value object
5. Apply secret scrubbing to request/response bodies
6. Generate deterministic ID: `SHA-256(method + url + timestamp + status)`

**Error Recovery**:
- Missing `log` or `entries`: return empty array with warning
- Invalid timestamp: use `Date.now()` fallback with warning
- Broken entry: skip with warning, continue processing

### `logParser.ts` Contract

**Input**: Text content (JSONL or plain log lines)
**Output**: `{ logs: NormalizedLog[], warnings: string[] }`

**JSONL Format**:
```json
{"timestamp": "2024-12-03T19:17:00.123Z", "level": "info", "message": "Request processed", "requestId": "req-123"}
```

**Nginx Pattern** (regex):
```
^(?<ip>\S+) \S+ \S+ \[(?<timestamp>[^\]]+)\] "(?<method>\S+) (?<path>\S+) HTTP\/[\d.]+" (?<status>\d+) (?<bytes>\S+) "(?<referrer>[^"]*)" "(?<userAgent>[^"]*)"$
```

**Timestamp Normalization**:
- ISO-8601 with timezone: parse directly
- ISO-8601 without timezone: assume UTC
- Custom format with offset (`+05:30`): convert to UTC
- Unix epoch (seconds or ms): convert to ms
- Fallback: `Date.now()` with warning

### `configParser.ts` Contract

**Input**: YAML/JSON content
**Output**: `{ config: object, findings: ConfigFinding[], warnings: string[] }`

**Detection Rules**:
1. **CORS_WILDCARD_WITH_CREDENTIALS**: `origin: "*"` with `credentials: true`
2. **SMALL_DB_POOL**: Database pool size < 5 connections
3. **MISSING_RETRY_BACKOFF**: No exponential backoff configuration
4. **HARDCODED_SECRET**: Plain text passwords, API keys, tokens
5. **INSECURE_PROTOCOL**: HTTP (not HTTPS) endpoints

**Security**: All secret values scrubbed before storing in findings

### `secretScrubber.ts` Contract

**Input**: Any text content
**Output**: `{ scrubbed: string, leaks: SecretLeak[] }`

```typescript
interface SecretLeak {
  type: 'jwt' | 'bearer' | 'query_secret' | 'email';
  value: string;        // Original value (for hash only)
  hash: string;         // SHA-256 of original for deduplication
  context: {
    fileId?: string;
    line?: number;
    column?: number;
    field?: string;     // e.g., 'requestBody', 'query.token'
  };
}
```

**Detection Patterns**:
- JWT: `^eyJ[a-zA-Z0-9_-]+\.eyJ[a-zA-Z0-9_-]+\.([a-zA-Z0-9_-]+)?$`
- Bearer: `^Bearer\s+([a-zA-Z0-9._-]+)$`
- Query secret: `(token|api_key|secret|password)=([^&\s]+)`
- Email: RFC 5322 compliant regex

## Suture Engine Algorithm

### Correlation Algorithm
```
for each request in requests:
  if request.requestId exists:
    find all logs with matching requestId
    create suture with matchType='requestId', confidence=1.0
  else:
    find logs within ±500ms window
    normalize both paths (remove IDs, lowercase)
    if paths match:
      create suture with matchType='temporal'
      confidence = 1.0 - (abs(timeDiff) / 1000)
```

### Timeline Bucketing
1. Find overall time range: `min(timestamp)` to `max(timestamp)`
2. Create 1000ms buckets covering range
3. For each bucket:
   - Count requests with timestamps in bucket
   - Count errors (status ≥ 400)
   - Calculate average/max latency
   - Compute anomaly score (see detectors)

## WASM SQLite Schema

```sql
-- Requests table
CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  har_id TEXT,
  request_id TEXT,
  timestamp INTEGER NOT NULL,
  method TEXT NOT NULL,
  url TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  request_headers TEXT,  -- JSON string
  response_headers TEXT, -- JSON string
  query TEXT,            -- JSON string
  request_body TEXT,
  response_body TEXT,
  timing TEXT,           -- JSON string
  warnings TEXT          -- JSON string
);

-- Logs table  
CREATE TABLE logs (
  id TEXT PRIMARY KEY,
  timestamp INTEGER NOT NULL,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  request_id TEXT,
  raw TEXT NOT NULL,
  source TEXT NOT NULL,
  fields TEXT,           -- JSON string
  warnings TEXT          -- JSON string
);

-- Suture links
CREATE TABLE sutures (
  request_id TEXT NOT NULL,
  log_id TEXT NOT NULL,
  confidence REAL NOT NULL,
  match_type TEXT NOT NULL,
  temporal_delta INTEGER,
  PRIMARY KEY (request_id, log_id),
  FOREIGN KEY (request_id) REFERENCES requests(id),
  FOREIGN KEY (log_id) REFERENCES logs(id)
);

-- Anomalies
CREATE TABLE anomalies (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  severity TEXT NOT NULL,
  confidence REAL NOT NULL,
  start_time INTEGER NOT NULL,
  end_time INTEGER NOT NULL,
  description TEXT NOT NULL,
  evidence TEXT,         -- JSON string
  recommendation TEXT NOT NULL
);

-- Config findings
CREATE TABLE config_findings (
  id TEXT PRIMARY KEY,
  severity TEXT NOT NULL,
  category TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  message TEXT NOT NULL,
  path TEXT NOT NULL,
  value TEXT,            -- Scrubbed JSON
  recommendation TEXT NOT NULL
);
```

## Anomaly Detection Rules

### Cascading 5xx / N+1 Latency Storm
**Trigger**: >3 consecutive 5xx responses within 2-second window
**OR** latency spike >500% of 60-second rolling baseline
**Confidence**: 0.9 for exact matches, 0.7 for near matches

### Retry Storm / 429 Avalanche
**Trigger**: >5 identical request patterns (same path + params) with 429/503 status within 3-second window
**Pattern identity**: Normalized path + sorted query params
**Confidence**: Scales with count (5=0.6, 10=0.9, 20=1.0)

### PII/JWT Leak Detection
**Trigger**: Any `SecretLeak` record from scrubber
**Severity**: Critical for JWT/Bearer, High for query secrets, Medium for emails
**Confidence**: 1.0 (deterministic)

### Insecure CORS
**Trigger**: `CORS_WILDCARD_WITH_CREDENTIALS` finding
**Severity**: High
**Confidence**: 1.0

## Property-Based Test Specifications

### Parser Crash Safety
```typescript
// For each parser, test with arbitrary strings
fc.property(
  fc.string(),
  (input) => {
    const result = parser(input);
    return result !== undefined && 
           result !== null &&
           'warnings' in result &&
           Array.isArray(result.warnings);
  }
)
```

### Secret Scrubbing Completeness
```typescript
// Generate JWTs, Bearer tokens, emails
fc.property(
  fc.oneof(
    fc.stringMatching(/^eyJ[a-zA-Z0-9_-]{20,}\.eyJ[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{20,}$/),
    fc.stringMatching(/^Bearer\s+[a-zA-Z0-9._-]{20,}$/),
    fc.emailAddress()
  ),
  (secret) => {
    const { scrubbed } = scrubSecrets(`test ${secret} test`);
    return !scrubbed.includes(secret) &&
           scrubbed.includes('[REDACTED_');
  }
)
```

### SQL Sandbox Enforcement
```typescript
// Test all mutating SQL statements
const mutatingStatements = [
  'DROP TABLE requests',
  'DELETE FROM logs',
  'UPDATE requests SET status=200',
  'INSERT INTO logs VALUES (...)',
  'ALTER TABLE requests ADD COLUMN test',
  'ATTACH DATABASE',
  'VACUUM'
];

mutatingStatements.forEach(stmt => {
  expect(() => executeReadOnlyQuery(stmt)).toThrow(/read-only/);
});
```

### Timeline Monotonicity
```typescript
// Mixed timezone offsets should sort correctly
fc.property(
  fc.array(fc.record({
    ts: fc.oneof(
      fc.date().map(d => d.toISOString()),
      fc.integer().map(n => n.toString()), // Unix epoch
      fc.stringMatching(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}/)
    ),
    value: fc.string()
  })),
  (entries) => {
    const normalized = normalizeTimestamps(entries);
    const sorted = [...normalized].sort((a, b) => a.timestamp - b.timestamp);
    return normalized.every((entry, i) => entry.timestamp === sorted[i].timestamp);
  }
)
```

## Performance Considerations

### Memory Management
1. Release raw file strings after parsing
2. Use streaming parsing for large files (>10MB)
3. SQLite page cache limited to 100MB
4. Web Workers for heavy computation (future)

### Database Optimization
1. Create indexes on: `requests(timestamp, status)`, `logs(timestamp, request_id)`
2. Use WAL mode for concurrent reads
3. PRAGMA synchronous = NORMAL for better performance
4. Vacuum after large imports

### Browser Compatibility
1. WebAssembly support: Chrome 57+, Firefox 53+, Safari 11+
2. IndexedDB for persistence across reloads
3. Fallback to in-memory SQLite if WebAssembly fails