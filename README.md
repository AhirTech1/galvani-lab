# GALVANI

**Frankenstein’s operating table for dead logs, network traces, and configs.**

GALVANI is a 100% client-side forensic lab that stitches disconnected `.har` browser traces, `.log`/`.jsonl` server streams, and `.yaml`/`.json` configs into a living, in-browser autopsy. It correlates requests to log lines, replays the incident on a CRT ECG monitor, detects root causes, and lets you simulate config fixes — all without uploading a single byte.

No backend. No external LLM. No data leaves the browser.

## What it does

- **Organ intake:** Drop a real Chrome DevTools `.har`, a server `.log`/`.jsonl`, and a `.yaml`/`.json` config onto the Operating Table.
- **Suture correlation:** Matches browser requests to server logs by `x-request-id`, endpoint, and timestamp (including mixed `Z` / `+05:30` / epoch formats).
- **CRT reanimation:** Replays the incident as a phosphor ECG with a WebAudio heartbeat, latency/error telemetry, and a live request ⟷ log suture ticker.
- **Autopsy & graph:** Ranked Cause of Death cards, a live-synced anatomical dependency graph, and one-click jumps to the exact failure second.
- **Organ Transplant:** Edit `config.yaml`, run a deterministic counterfactual simulation, and compare the crimson ghost trace against the revived patient.
- **WASM SQLite console:** Query normalized incidents locally with `sql.js`; mutating SQL is blocked by a read-only sandbox.
- **Exports:** Download a scrubbed Markdown postmortem or a Kiro remediation spec (`requirements.md` + `tasks.md`).
- **Guided tour:** A six-step interactive walkthrough that auto-switches lab tabs and keeps the spotlight clickable.

## Pre-loaded cadavers

Three correlated incident bundles live in `public/cadavers/`:

| Cadaver | Incident |
| --- | --- |
| `black-friday-collapse` | Connection-pool exhaustion, N+1 queries, and 504s |
| `phantom-token-leak` | JWT/PII exposure and wildcard-CORS failures |
| `retry-storm` | Zero-backoff retries turning 429s into a 503 collapse |

## Tech stack

- **Next.js 16** (App Router) + **TypeScript** + **Tailwind CSS v4**
- **sql.js** (WebAssembly SQLite) for the in-browser dissection console
- **@xyflow/react** for the anatomical graph
- **js-yaml** for config parsing
- **Vitest** + **fast-check** for unit and property-based tests
- **lucide-react** for icons

## Getting started

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

`npm install` runs a `postinstall` step that copies `sql-wasm.wasm` into `public/` and generates Next.js route types.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the development server |
| `npm run build` | Production build |
| `npm start` | Serve the production build |
| `npm run lint` | ESLint |
| `npm run typecheck` | Generate route types + `tsc --noEmit` |
| `npm test` | Run Vitest suites |

## Project layout

```text
src/
  types/        Shared TypeScript contracts (organs, sessions, engine, transplant)
  parsers/      Pure HAR, log, and config parsers + PII/secret scrubber
  engine/       Suture correlation, WASM SQLite, anomaly detectors, postmortem export
  lib/          Engine adapter, transplant simulator, Kiro spec exporter, scroll/audio helpers
  components/   Command deck, CRT monitor, operating table, graph, transplant, tour
public/
  cadavers/     Pre-loaded incident bundles + manifest
  sql-wasm.wasm SQLite WASM binary (copied by postinstall)
```

## Verification

```bash
npx tsc --noEmit
npx vitest run
npm run build
```

## Privacy & deployment

GALVANI performs all parsing, correlation, simulation, and SQL locally in the browser. It is designed for static/Vercel free hosting and requires no backend services, external databases, or third-party LLM calls.