/**
 * GALVANI Engine Barrel Export
 *
 * Exports the live engine implementation with exact contracts expected by
 * src/lib/galvaniClient.ts.
 *
 * Functions exported:
 * - ingestOrgans: Parse organs, correlate, detect anomalies, return full session
 * - runReadOnlySql: Execute safe SQL queries against WASM SQLite
 * - generatePostmortemMarkdown: Export incident report in markdown format
 */

// Re-export wasmDb functions
export {
  validateReadOnlySql,
  dropSessionDatabase,
  loadSqlStatic,
  SCHEMA,
  normalizeCell,
  buildDatabase,
  runReadOnlySqlImpl,
} from "./wasmDb";

// Re-export sutureEngine functions
export { buildSutures, buildVitals, computeWindow } from "./sutureEngine";

// Re-export autopsyDetectors functions
export * from "./autopsyDetectors";

// Re-export ingest functions
export * from "./ingest";
