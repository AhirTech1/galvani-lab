# GALVANI — Engineering Ground Rules

## Mission
GALVANI ("Frankenstein's Operating Table for Dead Logs, Network Traces, and Configs") is a 100% client-side browser forensic lab built for Kiroween 2026 (Frankenstein category). It stitches disconnected `.har` traces, `.log`/`.jsonl` server streams, and `.yaml`/`.json` configs into an in-browser WebAssembly SQLite (`sql.js`) database, replays the incident with a WebAudio CRT ECG monitor, and detects root causes with zero server uploads.

## Hard Architectural Constraints
- **100% Client-Side Execution:** No backend API routes, no external databases, no third-party LLM calls required to run core diagnostics. App must stay live on static/Vercel free hosting through January 29, 2027.
- **Strict Directory Boundaries:**
  - `src/types/` — Shared TypeScript interfaces (`OrganFile`, `NormalizedRequest`, `NormalizedLog`, `ConfigFinding`, `SutureLink`, `AnomalyReport`, `CadaverBundle`).
  - `src/parsers/` — Pure TypeScript parsers (HAR, JSONL/Nginx logs, YAML/JSON config) + mandatory PII/secret scrubber.
  - `src/engine/` — Suture correlation engine, `sql.js` WASM database loader/query runner, deterministic anomaly detectors, and Markdown postmortem exporter.
  - `src/components/` — UI components (Operating Table, Galvanic Switch, Canvas CRT ECG + WebAudio, Anatomical Graph, SQL Dissection Console).
  - `public/cadavers/` — 3 realistic pre-loaded incident bundles (`black-friday-collapse`, `phantom-token-leak`, `retry-storm`).
- **Verification Commands:**
  - Typecheck: `npx tsc --noEmit`
  - Unit & Property-Based Tests: `npx vitest run`
  - Production Build: `npm run build`

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
