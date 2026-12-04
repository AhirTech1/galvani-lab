"use client";

import { useEffect, useMemo, useState } from "react";
import { Copy, RotateCcw, Scissors, Zap } from "lucide-react";

import {
  buildRecommendedPatch,
  simulateTransplant,
  type TransplantResult,
} from "@/lib/transplantSimulator";
import type { AutopsySession } from "@/types/engine";

interface OrganTransplantProps {
  session: AutopsySession | null;
  result: TransplantResult | null;
  onTransplant: (result: TransplantResult) => void;
  onReset: () => void;
}

function DiffView({ diff }: { diff: string }) {
  return (
    <div className="max-h-[420px] overflow-auto border border-ink bg-ink p-4 font-mono text-sm leading-relaxed">
      {diff.split("\n").map((line, index) => {
        const className = line.startsWith("+")
          ? "text-phosphor"
          : line.startsWith("-")
            ? "text-[#FCA5A5]"
            : line.startsWith("@@")
              ? "text-brass"
              : "text-parchment/80";
        return (
          <div key={index} className={`whitespace-pre ${className}`}>
            {line || " "}
          </div>
        );
      })}
    </div>
  );
}

function DeltaCard({
  label,
  before,
  after,
  suffix = "",
}: {
  label: string;
  before: string | number;
  after: string | number;
  suffix?: string;
}) {
  return (
    <div className="min-w-0 overflow-hidden border border-ink bg-parchment px-3 py-3">
      <p className="text-sm font-semibold uppercase tracking-[0.12em] text-ink-muted">
        {label}
      </p>
      <p className="mt-2 whitespace-nowrap font-serif text-lg xl:text-xl">
        <span className="text-crimson">{before}</span>
        <span className="px-2 text-ink-muted">→</span>
        <span className="text-[#15803D]">
          {after}
          {suffix}
        </span>
      </p>
    </div>
  );
}

export function OrganTransplant({
  session,
  result,
  onTransplant,
  onReset,
}: OrganTransplantProps) {
  const originalYaml = useMemo(
    () =>
      session?.organs.find((organ) => organ.type === "config")?.content ?? "",
    [session],
  );
  const [yaml, setYaml] = useState(originalYaml);
  const [copied, setCopied] = useState(false);
  const errorLabel = session?.requests.some(
    (request) => request.status === 504,
  )
    ? "504 Errors"
    : "5XX Errors";

  useEffect(() => {
    setYaml(originalYaml);
    setCopied(false);
  }, [originalYaml]);

  const runTransplant = () => {
    if (!session) return;
    onTransplant(simulateTransplant(session, yaml));
  };

  const copyDiff = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.gitDiff);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section
      className="border border-ink bg-specimen"
      data-tour="tour-tab-transplant"
    >
      <div className="border-b border-ink px-6 py-5 md:px-8">
        <h2 className="font-serif text-2xl">
          Organ Transplant <span className="text-brass">⚡</span>
        </h2>
        <p className="mt-1 text-base text-ink-muted">
          Patch the config, re-shock the cadaver, and compare the ghost trace
          against the revived patient.
        </p>
      </div>

      {!session ? (
        <div className="flex min-h-64 flex-col items-center justify-center p-10 text-center">
          <Scissors size={32} strokeWidth={1.25} className="text-ink-muted" />
          <p className="mt-4 font-serif text-2xl">No organ on the table.</p>
          <p className="mt-2 max-w-xl text-base text-ink-muted">
            Load an incident first, then edit its config to simulate a
            counterfactual recovery.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 p-6 md:p-8 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <div className="flex items-center justify-between border border-ink bg-parchment px-4 py-3">
              <span className="text-sm font-semibold uppercase tracking-[0.12em]">
                config.yaml
              </span>
              <span className="text-sm text-ink-muted">Editable organ</span>
            </div>
            <textarea
              value={yaml}
              onChange={(event) => setYaml(event.target.value)}
              rows={18}
              spellCheck={false}
              className="w-full resize-y border border-t-0 border-ink bg-ink p-4 font-mono text-sm leading-relaxed text-parchment outline-none focus:border-brass"
            />
            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => setYaml(buildRecommendedPatch(session))}
                className="border border-ink bg-parchment px-4 py-3 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-ink hover:text-parchment"
              >
                Apply Recommended Surgical Patch
              </button>
              <button
                type="button"
                onClick={() => {
                  setYaml(originalYaml);
                  onReset();
                }}
                className="flex items-center gap-2 border border-ink bg-parchment px-4 py-3 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-ink hover:text-parchment"
              >
                <RotateCcw size={16} /> Reset Organ
              </button>
            </div>
            <button
              type="button"
              onClick={runTransplant}
              className="mt-4 flex w-full items-center justify-center gap-2 border-2 border-ink bg-brass px-4 py-4 text-base font-bold uppercase tracking-[0.08em] text-parchment hover:bg-ink"
            >
              <Zap size={18} /> Transplant & Re-shock
            </button>
          </div>

          <div className="min-w-0 lg:col-span-7">
            {result ? (
              <div className="space-y-6">
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <DeltaCard
                    label={errorLabel}
                    before={result.errorsBefore}
                    after={result.errorsAfter}
                  />
                  <DeltaCard
                    label="P95 Latency"
                    before={`${result.p95BeforeMs}ms`}
                    after={result.p95AfterMs}
                    suffix="ms"
                  />
                  <DeltaCard
                    label="Leaks"
                    before={result.leaksBefore}
                    after={result.leaksAfter}
                  />
                  <DeltaCard
                    label="Survival"
                    before={`${result.survivalBefore}%`}
                    after={`${result.survivalAfter}%`}
                  />
                </div>

                <div className="border border-ink bg-parchment">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink px-4 py-3">
                    <span className="text-sm font-semibold uppercase tracking-[0.12em]">
                      Unified git diff
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyDiff()}
                      className="flex items-center gap-2 border border-ink bg-specimen px-3 py-1.5 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-ink hover:text-parchment"
                    >
                      <Copy size={14} />
                      {copied ? "Copied" : "Copy git diff"}
                    </button>
                  </div>
                  <DiffView diff={result.gitDiff} />
                </div>
              </div>
            ) : (
              <div className="flex min-h-64 flex-col items-center justify-center border border-dashed border-ink-muted bg-parchment p-10 text-center">
                <Zap size={32} strokeWidth={1.25} className="text-brass" />
                <p className="mt-4 font-serif text-2xl">
                  Ready for counterfactual surgery.
                </p>
                <p className="mt-2 max-w-xl text-base text-ink-muted">
                  Apply the recommended patch, then hit Transplant & Re-shock to
                  compare the ghost trace with the revived patient.
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}