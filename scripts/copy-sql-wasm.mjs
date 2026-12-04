#!/usr/bin/env node
/**
 * Copies the sql.js WebAssembly binary into public/ so the browser build of
 * sql.js can locate it at runtime (see src/engine/db.ts later).
 *
 * Runs automatically via the `postinstall` npm script.
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "node_modules", "sql.js", "dist", "sql-wasm.wasm");
const destination = join(root, "public", "sql-wasm.wasm");

if (!existsSync(source)) {
  console.warn(`[copy-sql-wasm] sql.js wasm not found at ${source}; skipping.`);
  process.exit(0);
}

mkdirSync(dirname(destination), { recursive: true });
copyFileSync(source, destination);
console.log(`[copy-sql-wasm] copied sql-wasm.wasm -> public/sql-wasm.wasm`);