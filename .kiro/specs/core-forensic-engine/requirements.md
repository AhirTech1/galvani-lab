# GALVANI Core Forensic Engine Requirements (EARS Notation)

## Scope
Client-side forensic engine that stitches `.har` network traces, `.log`/`.jsonl` server logs, and `.yaml`/`.json` configs into a WebAssembly SQLite database, detects anomalies, and exports Markdown postmortems.

---

### **Core Functional Requirements**

**FR1 - HAR Parser**
**WHEN** a user loads a `.har` file (JSON format per HTTP Archive specification)
**THEN** `harParser.ts` MUST extract each request's:
- HTTP method, URL, normalized path, status code
- Request/response headers (including `x-request-id` if present)
- Query parameters and request/response body (scrubbed for secrets)
- Timing data (startTime, wait, receive)
- **ALWAYS** return `{ requests: NormalizedRequest[], warnings: string[] }`
- **NEVER** crash on malformed JSON, missing fields, or invalid timestamps

**FR2 - Log Parser**
**WHEN** a user loads `.jsonl` structured logs or plain-text/Nginx `.log` lines
**THEN** `logParser.ts` MUST:
- Parse JSONL lines as `{ timestamp, level, message, requestId?, ...fields }`
- Parse Nginx/plain logs via regex patterns for timestamp, level, message
- Normalize ALL timestamps (ISO-8601, UTC, timezone-offset like `+05:30`, Unix epoch) to UTC epoch milliseconds
- **IF** `requestId` field is present in structured logs, preserve it
- **ALWAYS** return `{ logs: NormalizedLog[], warnings: string[] }`
- **NEVER** crash on broken UTF-8, truncated lines, or unparseable timestamps

**FR3 - Config Parser**
**WHEN** a user loads `.yaml` or `.json` configuration files
**THEN** `configParser.ts` MUST:
- Parse YAML/JSON safely with fallback to empty object
- Flag risky security settings:
  - Wildcard CORS with credentials enabled
  - Database connection pools < 5 connections
  - Missing exponential retry backoff configuration
  - Hardcoded secrets in plain text
- **ALWAYS** return `{ config: object, findings: ConfigFinding[], warnings: string[] }`
- **NEVER** crash on invalid YAML/JSON syntax

**FR4 - Secret Scrubber**
**WHEN** ANY parser processes text containing JWTs, Bearer tokens, query secrets, or emails
**THEN** `secretScrubber.ts` MUST:
- Detect and record leak locations (file, line, column context)
- Replace values with deterministic tags:
  - `[REDACTED_JWT]` for JWT patterns (`eyJ...`)
  - `[REDACTED_BEARER]` for `Authorization: Bearer ...`
  - `[REDACTED_SECRET]` for query params (`token=`, `api_key=`, `secret=`, `password=`)
  - `[REDACTED_EMAIL]` for email addresses
- Return scrubbed string AND leak records for security findings
- **MUST** apply to ALL parsers before data enters SQLite or exported reports

**FR5 - Suture Correlation Engine**
**WHEN** parsed requests and logs are available
**THEN** `sutureEngine.ts` MUST:
- Correlate by exact `requestId` match when present
- **ELSE** correlate by normalized path + ±500ms temporal window
- Produce deterministic `SutureLink[]` edges (request → matching log(s))
- Bucket timeline into 1-second intervals with vital signs:
  - Average latency per bucket
  - Error count (4xx/5xx) per bucket  
  - BPM pulse rate (requests per second)
- **NEVER** produce overlapping or contradictory edges for same request

**FR6 - WASM SQLite Engine**
**WHEN** the application initializes
**THEN** `wasmDb.ts` MUST:
- Load `sql.js` using `/sql-wasm.wasm` from public directory
- Create tables: `requests`, `logs`, `sutures`, `anomalies`, `config_findings`
- Support bulk idempotent inserts (skip duplicates by hash)
- Expose read-only SQL query runner enforcing SQL sandbox invariant
- **ENSURE** all scrubbed data persists across page reloads within same session

**FR7 - Anomaly Detectors**
**WHEN** sutured timeline data is available
**THEN** `autopsyDetectors.ts` MUST detect:
- **Cascading 5xx / N+1 latency storms**: >3 consecutive 5xx errors in 2-second window OR latency spike >500% baseline
- **Retry Storm / 429 avalanches**: >5 identical request patterns with 429/503 status in 3-second window
- **Leaked JWT/PII & insecure CORS**: Any security finding from scrubber or config parser
- Generate `AnomalyReport[]` with confidence score (0-1) and evidence references

**FR8 - Postmortem Exporter**
**WHEN** an incident analysis is complete
**THEN** `generatePostmortemMarkdown()` MUST produce:
- Executive summary with timeline
- Anomaly findings with scrubbed evidence
- Config security recommendations
- SQL queries used for diagnosis (for reproducibility)
- **ALL** sensitive data scrubbed per FR4

---

### **Security & Quality Requirements**

**SQ1 - Zero-Crash Parsing**
**FOR ALL** parsers in `src/parsers/`
**THE SYSTEM SHALL** handle arbitrary malformed inputs (broken JSON, invalid UTF-8, missing fields)
**WITHOUT** throwing unhandled exceptions
**AND SHALL** return typed `{ items, warnings }` result with recovery warnings

**SQ2 - Read-Only SQL Sandbox**
**WHEN** user executes any SQL query in the SQL Dissection Console
**THE SYSTEM SHALL** allow only:
- `SELECT` statements
- `WITH` (CTE) statements  
- `PRAGMA table_info`
- `EXPLAIN` statements
**AND SHALL** block all mutating statements:
- `DROP`, `DELETE`, `UPDATE`, `INSERT`
- `ALTER`, `ATTACH`, `CREATE`, `VACUUM`

**SQ3 - Deterministic Property-Based Testing**
**FOR ALL** parsers, scrubbers, and suture correlators
**THE SYSTEM SHALL** have `fast-check` property tests in `src/engine/__tests__/invariants.pbt.test.ts` verifying:
- Crash-safety on arbitrary fuzzed strings for all 3 parsers
- Scrubbing completeness on arbitrary generated JWTs, Bearer tokens, and emails
- Read-only SQL sandbox rejection of all mutating statements (`DROP`, `DELETE`, `UPDATE`, `INSERT`, `ALTER`)
- Deterministic, monotonically sorted timeline buckets across mixed timezone offsets

**SQ4 - Client-Side Execution**
**THE SYSTEM SHALL** execute 100% client-side
**WITHOUT** backend API calls, external databases, or third-party LLM dependencies
**TO MAINTAIN** operation on static/Vercel free hosting through January 29, 2027

---

### **Performance Requirements**

**PR1 - File Processing**
**WHEN** processing typical incident bundles (≤10MB total)
**THE SYSTEM SHALL** complete parsing, correlation, and database insertion within 5 seconds
**ON** modern desktop browsers (Chrome 120+, Firefox 120+)

**PR2 - Memory Management**
**THE SYSTEM SHALL** release raw file contents from memory after parsing
**AND SHALL** store only normalized, scrubbed data in WASM SQLite
**TO MAINTAIN** <500MB heap usage with 100MB forensic bundles

---

### **Interface Requirements**

**IR1 - Type Definitions**
**THE SYSTEM SHALL** define in `src/types/`:
- `OrganFile` (original file metadata)
- `NormalizedRequest`, `NormalizedLog`
- `ConfigFinding`, `SutureLink`
- `AnomalyReport`, `CadaverBundle`

**IR2 - Directory Structure**
**THE SYSTEM SHALL** maintain strict boundaries:
- `src/types/` – Shared TypeScript interfaces only
- `src/parsers/` – Pure parsers + secret scrubber
- `src/engine/` – Suture correlation, WASM DB, detectors, exporter
- `src/components/` – UI components only
- `public/cadavers/` – Pre-loaded incident bundles