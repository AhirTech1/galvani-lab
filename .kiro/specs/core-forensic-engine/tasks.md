# GALVANI Core Forensic Engine - Implementation Tasks

## Phase 1: Project Setup & Type Definitions
**Goal**: Establish foundation with shared TypeScript interfaces

### T1.1: Create Type Definitions
- [ ] Create `src/types/index.ts` with all core interfaces:
  - `OrganFile`, `NormalizedRequest`, `NormalizedLog`
  - `ConfigFinding`, `SutureLink`, `TimelineBucket`
  - `AnomalyReport`, `CadaverBundle`, `SecretLeak`
- [ ] Export all types from `src/types/index.ts`
- [ ] Add JSDoc comments for each interface
- **Verification**: `npx tsc --noEmit` passes, all types compile

### T1.2: Setup Test Infrastructure
- [ ] Install test dependencies: `fast-check`, `@types/fast-check`
- [ ] Update `package.json` scripts: `"test": "vitest run"`
- [ ] Create `src/engine/__tests__/` directory
- [ ] Configure vitest with proper TypeScript support
- **Verification**: `npm run test` runs successfully (0 tests initially)

## Phase 2: Parser Implementation
**Goal**: Build crash-safe parsers with secret scrubbing

### T2.1: Secret Scrubber (`src/parsers/secretScrubber.ts`)
- [ ] Implement `scrubSecrets(text: string): { scrubbed: string, leaks: SecretLeak[] }`
- [ ] Add regex patterns for JWT, Bearer, query secrets, emails
- [ ] Create deterministic redaction tags
- [ ] Add property-based tests for scrubbing completeness
- **Verification**: Tests pass for 1000+ generated secrets, no false negatives

### T2.2: HAR Parser (`src/parsers/harParser.ts`)
- [ ] Implement `parseHar(content: string): { requests: NormalizedRequest[], warnings: string[] }`
- [ ] Extract: method, URL, status, headers, timing, `x-request-id`
- [ ] Normalize paths and parse query strings
- [ ] Apply secret scrubbing to request/response bodies
- [ ] Add crash-safety tests with malformed JSON
- **Verification**: Parses sample HAR files, returns warnings for issues

### T2.3: Log Parser (`src/parsers/logParser.ts`)
- [ ] Implement `parseLogs(content: string): { logs: NormalizedLog[], warnings: string[] }`
- [ ] Support JSONL format with structured fields
- [ ] Support Nginx/plain logs via regex patterns
- [ ] Normalize timestamps to UTC epoch milliseconds
- [ ] Extract `requestId` from structured logs
- **Verification**: Handles mixed timestamp formats, returns normalized UTC ms

### T2.4: Config Parser (`src/parsers/configParser.ts`)
- [ ] Implement `parseConfig(content: string, type: 'yaml' | 'json'): { config: object, findings: ConfigFinding[], warnings: string[] }`
- [ ] Use safe YAML/JSON parsing with fallbacks
- [ ] Implement detection rules for risky settings
- [ ] Apply secret scrubbing to config values
- **Verification**: Flags CORS wildcard, small DB pools, missing retry config

## Phase 3: Suture Engine
**Goal**: Correlate requests with logs and create timeline

### T3.1: Suture Correlation (`src/engine/sutureEngine.ts`)
- [ ] Implement `sutureRequests(requests: NormalizedRequest[], logs: NormalizedLog[]): SutureLink[]`
- [ ] Exact match by `requestId` when present
- [ ] Temporal match (±500ms) by normalized path
- [ ] Calculate confidence scores (0-1)
- [ ] Ensure deterministic output (same input → same output)
- **Verification**: Test with sample data, edges match expected correlations

### T3.2: Timeline Bucketing (`src/engine/sutureEngine.ts`)
- [ ] Implement `createTimeline(requests: NormalizedRequest[], sutures: SutureLink[]): TimelineBucket[]`
- [ ] Create 1-second buckets covering entire incident
- [ ] Calculate: request count, error count, avg/max latency
- [ ] Compute BPM pulse rate (requests/second)
- **Verification**: Timeline monotonic, buckets cover entire range, no gaps

## Phase 4: WASM SQLite Engine
**Goal**: Build persistent storage with read-only sandbox

### T4.1: SQLite Initialization (`src/engine/wasmDb.ts`)
- [ ] Install `sql.js` dependency
- [ ] Create `scripts/copy-sql-wasm.mjs` to copy WASM file to `public/`
- [ ] Implement `initDb(): Promise<Database>` that loads `/sql-wasm.wasm`
- [ ] Create all required tables with proper schema
- **Verification**: Database initializes in browser, tables exist

### T4.2: Data Import (`src/engine/wasmDb.ts`)
- [ ] Implement `importRequests(requests: NormalizedRequest[]): Promise<void>`
- [ ] Implement `importLogs(logs: NormalizedLog[]): Promise<void>`
- [ ] Implement `importSutures(sutures: SutureLink[]): Promise<void>`
- [ ] Add idempotent inserts (skip duplicates by hash)
- [ ] Create indexes on timestamp, status, request_id columns
- **Verification**: Data persists across page reloads (IndexedDB)

### T4.3: Read-Only Query Runner (`src/engine/wasmDb.ts`)
- [ ] Implement `executeReadOnlyQuery(sql: string): Promise<any[]>`
- [ ] Block mutating statements: `DROP`, `DELETE`, `UPDATE`, `INSERT`, `ALTER`, `ATTACH`, `VACUUM`
- [ ] Allow only: `SELECT`, `WITH`, `PRAGMA table_info`, `EXPLAIN`
- [ ] Add property-based tests for sandbox enforcement
- **Verification**: Mutating statements throw error, SELECT works

## Phase 5: Anomaly Detection
**Goal**: Implement deterministic forensic detectors

### T5.1: Detector Implementation (`src/engine/autopsyDetectors.ts`)
- [ ] Implement `detectAnomalies(requests: NormalizedRequest[], logs: NormalizedLog[], sutures: SutureLink[], configFindings: ConfigFinding[]): AnomalyReport[]`
- [ ] Cascading 5xx: >3 consecutive 5xx in 2-second window
- [ ] N+1 latency storm: >500% latency spike vs baseline
- [ ] Retry storm: >5 identical 429/503 requests in 3-second window
- [ ] PII/JWT leaks: From secret scrubber findings
- [ ] Insecure CORS: From config findings
- **Verification**: Detects known patterns in test data

### T5.2: Postmortem Exporter (`src/engine/autopsyDetectors.ts`)
- [ ] Implement `generatePostmortemMarkdown(bundle: CadaverBundle): string`
- [ ] Include: executive summary, timeline, anomalies, evidence
- [ ] SQL queries used for diagnosis
- [ ] ALL sensitive data scrubbed
- [ ] Markdown formatting with sections
- **Verification**: Output contains no secrets, valid Markdown

## Phase 6: Property-Based Testing
**Goal**: Ensure crash-safety and correctness invariants

### T6.1: Property-Based Test File (`src/engine/__tests__/invariants.pbt.test.ts`)
- [ ] Create unified property test file as specified
- [ ] **Crash-safety**: Test all 3 parsers (HAR, log, config) with arbitrary fuzzed strings
- [ ] **Scrubbing completeness**: Test on arbitrary generated JWTs, Bearer tokens, and emails
- [ ] **SQL sandbox**: Test rejection of all mutating statements (`DROP`, `DELETE`, `UPDATE`, `INSERT`, `ALTER`)
- [ ] **Timeline monotonicity**: Test deterministic, monotonically sorted timeline buckets across mixed timezone offsets
- **Verification**: All 4 property test categories pass with fast-check

### T6.2: Parser-Specific Property Tests
- [ ] Create `src/parsers/__tests__/harParser.pbt.test.ts` for HAR-specific invariants
- [ ] Create `src/parsers/__tests__/logParser.pbt.test.ts` for timestamp normalization
- [ ] Create `src/parsers/__tests__/configParser.pbt.test.ts` for config parsing safety
- **Verification**: Each parser has dedicated property tests beyond the unified invariants

### T6.3: Secret Scrubbing Deep Tests
- [ ] Create `src/parsers/__tests__/secretScrubber.pbt.test.ts`
- [ ] Test edge cases: JWTs in different positions, encoded tokens
- [ ] Test performance with large inputs (10MB+)
- [ ] Verify deterministic redaction tags
- **Verification**: 100% detection rate on comprehensive test corpus

### T6.4: SQL Sandbox Comprehensive Tests
- [ ] Create `src/engine/__tests__/wasmDb.pbt.test.ts`
- [ ] Test all SQL injection attempts blocked
- [ ] Test complex SELECT queries work correctly
- [ ] Verify transaction boundaries respected
- **Verification**: Sandbox holds against all mutating statement variations

## Phase 7: Integration & Sample Data
**Goal**: End-to-end testing with realistic incidents

### T7.1: Create Sample Incident Bundles (`public/cadavers/`)
- [ ] `black-friday-collapse/`: 5xx cascade + retry storm
  - HAR: 100+ requests with increasing 503s
  - Logs: Server errors, health check failures
  - Config: Small DB pool, no retry backoff
- [ ] `phantom-token-leak/`: JWT leakage incident
  - HAR: Requests with Authorization headers
  - Logs: Debug logs containing tokens
  - Config: Wildcard CORS with credentials
- [ ] `retry-storm/`: 429 avalanche
  - HAR: Many identical 429 responses
  - Logs: Rate limit warnings
  - Config: Aggressive retry policy
- **Verification**: All bundles parse without errors

### T7.2: End-to-End Integration Test
- [ ] Create `src/engine/__tests__/integration.test.ts`
- [ ] Load sample bundle, run through entire pipeline
- [ ] Verify: parsing → correlation → database → detection → export
- [ ] Check no secrets in final output
- **Verification**: Full pipeline completes in <5s, produces valid postmortem

## Phase 8: Documentation & Final Verification
**Goal**: Ensure project meets all requirements

### T8.1: API Documentation
- [ ] Add JSDoc comments to all public functions
- [ ] Create `docs/api.md` with usage examples
- [ ] Document error handling patterns
- **Verification**: `npx typedoc` generates complete docs

### T8.2: Final Verification Checklist
- [ ] All parsers: Zero-crash property tests pass
- [ ] Secret scrubber: 100% detection on test corpus
- [ ] SQL sandbox: Blocks all mutating statements
- [ ] Deterministic: Same input → same output always
- [ ] Client-side: No external dependencies in runtime
- [ ] Performance: <5s for 10MB bundles
- [ ] Security: No secrets in exports or database
- **Verification**: All checks pass, ready for UI integration

---

## Task Dependencies
```
T1.1 → T2.1 → T2.2 → T3.1 → T4.2 → T5.1 → T7.2
      → T2.3 → T3.1
      → T2.4 → T5.1
      
T1.2 → T6.1 → T6.2 → T6.3 → T6.4
      → T4.3

T4.1 → T4.2 → T4.3
      → T7.2

T5.2 → T7.2
```

## Estimated Effort
- **Phase 1**: 2 hours (setup)
- **Phase 2**: 8 hours (4 parsers × 2 hours)
- **Phase 3**: 4 hours (correlation + timeline)
- **Phase 4**: 6 hours (WASM + sandbox)
- **Phase 5**: 4 hours (detectors + exporter)
- **Phase 6**: 6 hours (property tests)
- **Phase 7**: 4 hours (sample data + integration)
- **Phase 8**: 2 hours (documentation)
- **Total**: ~36 hours of focused work

## Success Criteria
1. **Zero crashes** on arbitrary input files
2. **100% secret detection** in test corpus
3. **Read-only SQL sandbox** enforced
4. **Deterministic output** for same inputs
5. **<5 second processing** for 10MB bundles
6. **Complete postmortem** generation with scrubbed data