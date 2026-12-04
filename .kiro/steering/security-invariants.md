---
inclusion: fileMatch
fileMatchPattern: ["src/parsers/**/*.ts", "src/engine/**/*.ts"]
---

# Security & Forensic Invariants

1. **Zero-Crash Parsing:** Every parser in `src/parsers/` MUST return a typed `{ items, warnings }` result and NEVER throw unhandled exceptions on malformed JSON, broken UTF-8, truncated HAR files, or missing timestamps.
2. **Mandatory PII & Secret Redaction:** Before storing payloads in WASM SQLite or exporting Markdown postmortems, `scrubSecrets()` MUST redact:
   - JWTs (`eyJ...`)
   - `Authorization: Bearer ...` headers
   - Query string secrets (`token=`, `api_key=`, `secret=`, `password=`)
   - Email addresses
   Replace redacted values with deterministic tags like `[REDACTED_JWT]`, `[REDACTED_BEARER]`, `[REDACTED_SECRET]`, `[REDACTED_EMAIL]`, and record the leak location as a security finding before masking.
3. **Read-Only SQL Sandbox:** User queries in the SQL Dissection Console MUST only allow `SELECT`, `WITH`, `PRAGMA table_info`, or `EXPLAIN` statements. Block `DROP`, `DELETE`, `UPDATE`, `INSERT`, `ATTACH`, and `ALTER`.
4. **Property-Based Testing Required:** Every parser, scrubber, and suture correlator must have `fast-check` property tests verifying crash-safety, redaction completeness, and timestamp sorting monotonicity.
