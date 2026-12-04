"use client";

import { useCallback, useEffect, useState } from "react";
import { Terminal } from "lucide-react";

import { FORENSIC_QUERY_PRESETS } from "@/lib/forensicQueries";
import { runReadOnlySql } from "@/lib/galvaniClient";
import type { AutopsySession, SqlQueryResult } from "@/types/engine";

export function SqlConsole({ session }: { session: AutopsySession | null }) {
  const [sql, setSql] = useState(FORENSIC_QUERY_PRESETS[0].sql);
  const [result, setResult] = useState<SqlQueryResult | null>(null);
  const [running, setRunning] = useState(false);

  const runQuery = useCallback(
    async (query: string) => {
      if (!session) return;
      setRunning(true);
      const nextResult = await runReadOnlySql(session, query);
      setResult(nextResult);
      setRunning(false);
    },
    [session],
  );

  useEffect(() => {
    if (!session) return;
    const initial = FORENSIC_QUERY_PRESETS[0].sql;
    setSql(initial);
    void runQuery(initial);
  }, [session, runQuery]);

  return (
    <div className="border border-ink bg-specimen" data-tour="tour-sql">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-ink px-6 py-5">
        <div className="flex items-center gap-3">
          <Terminal size={20} />
          <div>
            <h2 className="font-serif text-2xl">WASM SQLite Dissection Console</h2>
            <p className="mt-1 text-sm text-ink-muted">
              Read-only SQL against the in-browser database. Nothing leaves this
              tab.
            </p>
          </div>
        </div>
        <span className="border border-brass px-3 py-1 text-sm font-semibold uppercase tracking-[0.1em] text-brass">
          Read-only sandbox
        </span>
      </div>

      <div className="flex flex-wrap gap-3 border-b border-ink/20 p-6">
        {FORENSIC_QUERY_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            title={preset.description}
            onClick={() => {
              setSql(preset.sql);
              void runQuery(preset.sql);
            }}
            className="border border-ink bg-parchment px-3 py-2 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-ink hover:text-parchment"
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="p-6">
        <textarea
          value={sql}
          onChange={(event) => setSql(event.target.value)}
          rows={7}
          spellCheck={false}
          className="w-full resize-y border border-ink bg-ink p-4 font-mono text-sm leading-relaxed text-parchment outline-none focus:border-brass"
        />
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm uppercase tracking-[0.1em] text-ink-muted">
            SELECT · WITH · PRAGMA table_info · EXPLAIN
          </p>
          <button
            type="button"
            disabled={running || !session}
            onClick={() => void runQuery(sql)}
            className="border border-ink bg-brass px-5 py-3 text-sm font-bold uppercase tracking-[0.12em] text-parchment hover:bg-ink disabled:cursor-wait disabled:opacity-60"
          >
            {running ? "Running…" : "Run Query"}
          </button>
        </div>

        {result?.error ? (
          <div className="mt-4 border border-crimson bg-crimson/10 p-4 text-sm leading-relaxed text-crimson">
            {result.error}
          </div>
        ) : null}

        {result && !result.error ? (
          <div className="mt-4">
            <div className="overflow-x-auto border border-ink pb-2">
              <table className="w-full border-collapse text-left text-sm">
                <thead className="sticky top-0 bg-ink text-parchment">
                  <tr>
                    {result.columns.map((column) => (
                      <th
                        key={column}
                        className="border-r border-parchment/20 px-3 py-2 font-semibold uppercase tracking-[0.06em]"
                      >
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row, rowIndex) => (
                    <tr
                      key={rowIndex}
                      className="border-t border-ink/20 odd:bg-parchment even:bg-specimen"
                    >
                      {row.map((cell, cellIndex) => (
                        <td
                          key={cellIndex}
                          className="max-w-[320px] truncate border-r border-ink/10 px-3 py-2"
                          title={cell === null ? "NULL" : String(cell)}
                        >
                          {cell === null ? (
                            <span className="text-ink-muted">NULL</span>
                          ) : (
                            String(cell)
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-sm uppercase tracking-[0.1em] text-ink-muted">
              {result.rowCount} row(s) · {result.elapsedMs} ms · sql.js WASM
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}