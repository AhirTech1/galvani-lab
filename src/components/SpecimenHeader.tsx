"use client";

import type { MouseEvent } from "react";

import { symptomTagFor } from "@/lib/galvaniClient";
import type { CadaverBundle } from "@/types/galvani";

interface SpecimenHeaderProps {
  cadavers: CadaverBundle[];
  activeCadaverId: string | null;
  isLoading: boolean;
  canExport: boolean;
  onSelectCadaver: (bundle: CadaverBundle) => void;
  onOpenTour: () => void;
  onExportPostmortem: () => void;
  onExportKiroSpec: () => void;
}

export function SpecimenHeader({
  cadavers,
  activeCadaverId,
  isLoading,
  canExport,
  onSelectCadaver,
  onOpenTour,
  onExportPostmortem,
  onExportKiroSpec,
}: SpecimenHeaderProps) {
  const closeMenu = (event: MouseEvent<HTMLDivElement>) => {
    event.currentTarget.closest("details")?.removeAttribute("open");
  };

  return (
    <header className="border-b-2 border-ink bg-specimen">
      <div className="mx-auto max-w-[1600px] px-6 py-6 md:px-10">
        <div
          className="flex flex-wrap items-start justify-between gap-5"
          data-tour="tour-hero"
        >
          <div className="max-w-4xl">
            <h1 className="font-serif text-3xl font-semibold tracking-tight md:text-4xl">
              GALVANI <span className="text-brass">//</span> FORENSIC OPERATING
              TABLE
            </h1>
            <p className="mt-3 max-w-3xl text-base leading-relaxed text-ink-muted">
              Inspired by Frankenstein — stitch dead crash logs, browser
              traces, and server configs back to life to uncover why your app
              died.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onOpenTour}
              className="border border-ink bg-parchment px-4 py-2.5 text-sm font-semibold uppercase tracking-[0.12em] transition-colors hover:bg-ink hover:text-parchment"
            >
              ? Guided Tour
            </button>

            <details className="relative">
              <summary className="cursor-pointer list-none border border-ink bg-ink px-4 py-2.5 text-sm font-semibold uppercase tracking-[0.12em] text-parchment transition-colors hover:bg-brass [&::-webkit-details-marker]:hidden">
                Export ▾
              </summary>
              <div
                className="absolute right-0 z-50 mt-2 w-72 border border-ink bg-specimen shadow-[6px_6px_0_#18181B]"
                onClick={closeMenu}
              >
                <button
                  type="button"
                  disabled={!canExport}
                  onClick={onExportPostmortem}
                  className="block w-full border-b border-ink px-4 py-3 text-left text-sm font-semibold uppercase tracking-[0.08em] hover:bg-ink hover:text-parchment disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Scrubbed Postmortem (.md)
                </button>
                <button
                  type="button"
                  disabled={!canExport}
                  onClick={onExportKiroSpec}
                  className="block w-full px-4 py-3 text-left text-sm font-semibold uppercase tracking-[0.08em] hover:bg-ink hover:text-parchment disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Kiro Fix Spec (.kiro/specs/)
                </button>
              </div>
            </details>
          </div>
        </div>

        <div className="mt-6" data-tour="tour-cadavers">
          <div className="grid gap-4 md:grid-cols-3">
            {cadavers.map((bundle, index) => {
              const active = bundle.id === activeCadaverId;
              return (
                <button
                  key={bundle.id}
                  type="button"
                  disabled={isLoading}
                  onClick={() => onSelectCadaver(bundle)}
                  className={`border p-5 text-left transition-colors disabled:cursor-wait disabled:opacity-60 ${
                    active
                      ? "border-ink bg-ink text-parchment"
                      : "border-ink bg-parchment hover:border-brass"
                  }`}
                >
                  <span className="block text-sm font-semibold uppercase tracking-[0.16em] text-brass">
                    #{String(index + 1).padStart(2, "0")}
                  </span>
                  <span className="mt-1 block font-serif text-xl leading-tight">
                    {bundle.name}
                  </span>
                  <span
                    className={`mt-3 inline-block border px-3 py-1 text-sm font-semibold uppercase tracking-[0.12em] ${
                      active
                        ? "border-parchment/50 text-parchment"
                        : "border-ink text-ink-muted"
                    }`}
                  >
                    {symptomTagFor(bundle)}
                  </span>
                </button>
              );
            })}
          </div>
          {isLoading ? (
            <p className="mt-3 text-sm font-semibold uppercase tracking-[0.12em] text-brass">
              Loading specimen…
            </p>
          ) : null}
        </div>
      </div>
    </header>
  );
}