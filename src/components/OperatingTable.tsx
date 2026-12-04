"use client";

import type { DragEvent, ChangeEvent, ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Bone, Brain, Copy, ShieldAlert, Upload, X } from "lucide-react";

import { lockBodyScroll, unlockBodyScroll } from "@/lib/scrollChoreography";
import type { RedactionEvent } from "@/types/engine";
import type { OrganFile, OrganFileType } from "@/types/galvani";

interface OperatingTableProps {
  organs: OrganFile[];
  redactions: RedactionEvent[];
  isIngesting: boolean;
  onFileSelected: (type: OrganFileType, file: File) => void;
  onRemoveOrgan: (organId: string) => void;
}

const TRAYS: {
  type: OrganFileType;
  label: string;
  hint: string;
  accept: string;
  icon: typeof Brain;
}[] = [
  {
    type: "har",
    label: "Browser Trace",
    hint: ".har",
    accept: ".har,application/json",
    icon: Brain,
  },
  {
    type: "log",
    label: "Server Logs",
    hint: ".jsonl",
    accept: ".log,.jsonl,text/plain,application/json",
    icon: Activity,
  },
  {
    type: "config",
    label: "Server Config",
    hint: ".yaml",
    accept: ".yaml,.yml,.json",
    icon: Bone,
  },
];

const SECRET_HIGHLIGHT =
  /(\[REDACTED_[A-Z]+\]|eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}|Bearer\s+[A-Za-z0-9._~+/=-]+)/g;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function highlightSecrets(line: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  SECRET_HIGHLIGHT.lastIndex = 0;

  while ((match = SECRET_HIGHLIGHT.exec(line)) !== null) {
    if (match.index > cursor) {
      nodes.push(line.slice(cursor, match.index));
    }
    nodes.push(
      <mark
        key={`${match.index}-${cursor}`}
        className="bg-crimson/40 text-[#FCA5A5]"
      >
        {match[0]}
      </mark>,
    );
    cursor = match.index + match[0].length;
  }

  if (cursor < line.length) nodes.push(line.slice(cursor));
  return nodes;
}

function RawDataModal({
  organ,
  onClose,
}: {
  organ: OrganFile;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [closing, setClosing] = useState(false);
  const lines = organ.content.split(/\r?\n/);

  const requestClose = useCallback(() => {
    setClosing(true);
    window.setTimeout(onClose, 200);
  }, [onClose]);

  useEffect(() => {
    lockBodyScroll();
    return () => unlockBodyScroll();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") requestClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [requestClose]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(organ.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      className={`galvani-modal-backdrop fixed inset-0 z-[120] flex items-center justify-center bg-ink/80 p-4 md:p-8 ${
        closing ? "is-closing" : ""
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={`Raw data for ${organ.name}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        className={`galvani-modal-panel flex max-h-[90vh] w-full max-w-6xl flex-col border-2 border-ink bg-specimen shadow-[8px_8px_0_#A16207] ${
          closing ? "is-closing" : ""
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-ink px-6 py-5">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.16em] text-brass">
              Raw specimen
            </p>
            <h3 className="mt-1 font-serif text-2xl">{organ.name}</h3>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void copy()}
              className="flex items-center gap-2 border border-ink bg-parchment px-4 py-2 text-sm font-semibold uppercase tracking-[0.1em] hover:bg-ink hover:text-parchment"
            >
              <Copy size={16} />
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              onClick={requestClose}
              aria-label="Close raw data"
              className="border border-ink p-2 hover:bg-ink hover:text-parchment"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-ink px-4 py-4 font-mono text-sm leading-relaxed text-parchment">
          {lines.map((line, index) => (
            <div key={index} className="flex min-w-max">
              <span className="mr-5 inline-block w-12 shrink-0 select-none text-right text-parchment/40">
                {index + 1}
              </span>
              <span className="whitespace-pre">{highlightSecrets(line)}</span>
            </div>
          ))}
        </div>

        <div className="border-t border-ink px-6 py-4 text-sm text-ink-muted">
          {lines.length} lines · {formatBytes(organ.sizeBytes)} · secrets
          highlighted in crimson
        </div>
      </div>
    </div>
  );
}

export function OperatingTable({
  organs,
  redactions,
  isIngesting,
  onFileSelected,
  onRemoveOrgan,
}: OperatingTableProps) {
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [dragging, setDragging] = useState<OrganFileType | null>(null);
  const [rawOrgan, setRawOrgan] = useState<OrganFile | null>(null);

  const handleDrop = (
    event: DragEvent<HTMLDivElement>,
    type: OrganFileType,
  ) => {
    event.preventDefault();
    setDragging(null);
    const file = event.dataTransfer.files?.[0];
    if (file) onFileSelected(type, file);
  };

  const handleFileChange = (
    event: ChangeEvent<HTMLInputElement>,
    type: OrganFileType,
  ) => {
    const file = event.target.files?.[0];
    if (file) onFileSelected(type, file);
    event.target.value = "";
  };

  return (
    <section className="border border-ink bg-specimen" data-tour="tour-table">
      <div className="border-b border-ink px-6 py-5 md:px-8">
        <h2 className="font-serif text-2xl">The Operating Table</h2>
        <p className="mt-1 text-base text-ink-muted">
          Drop a browser trace, server stream, and config to stitch an incident
          together.
        </p>
      </div>

      <div className="grid gap-6 p-6 md:grid-cols-3 md:p-8">
        {TRAYS.map((tray, trayIndex) => {
          const Icon = tray.icon;
          const organ = organs.find((candidate) => candidate.type === tray.type);
          const redactionCount = organ
            ? redactions.filter((event) => event.organName === organ.name)
                .length
            : 0;
          const isDragging = dragging === tray.type;

          return (
            <div
              key={`${tray.type}-${organ?.id ?? "empty"}`}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(tray.type);
              }}
              onDragLeave={() => setDragging(null)}
              onDrop={(event) => handleDrop(event, tray.type)}
              style={{ animationDelay: `${trayIndex * 70}ms` }}
              className={`galvani-stagger-in border bg-parchment p-6 ${
                isDragging
                  ? "border-2 border-brass"
                  : "border-ink"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Icon size={22} strokeWidth={1.5} />
                  <div>
                    <h3 className="font-serif text-xl leading-tight">
                      {tray.label}
                    </h3>
                    <p className="mt-1 text-sm text-ink-muted">
                      {tray.hint}
                    </p>
                  </div>
                </div>
              </div>

              {organ ? (
                <div className="mt-5 border border-ink bg-specimen p-4">
                  <p className="truncate text-base font-semibold">
                    {organ.name}
                  </p>
                  <p className="mt-1 text-sm text-ink-muted">
                    {formatBytes(organ.sizeBytes)} · {organ.format.toUpperCase()}
                  </p>
                  <p
                    className={`mt-3 inline-flex items-center gap-2 border px-3 py-1 text-sm font-semibold uppercase tracking-[0.1em] ${
                      redactionCount > 0
                        ? "border-crimson text-crimson"
                        : "border-ink-muted text-ink-muted"
                    }`}
                  >
                    <ShieldAlert size={14} />
                    {redactionCount} redaction{redactionCount === 1 ? "" : "s"}
                  </p>

                  <div className="mt-4 flex flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={() => setRawOrgan(organ)}
                      className="border border-ink bg-ink px-4 py-2 text-sm font-semibold uppercase tracking-[0.1em] text-parchment hover:bg-brass"
                    >
                      View Raw Data
                    </button>
                    <button
                      type="button"
                      onClick={() => inputRefs.current[tray.type]?.click()}
                      className="border border-ink bg-parchment px-4 py-2 text-sm font-semibold uppercase tracking-[0.1em] hover:bg-ink hover:text-parchment"
                    >
                      Replace
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveOrgan(organ.id)}
                      className="border border-ink bg-parchment px-4 py-2 text-sm font-semibold uppercase tracking-[0.1em] hover:bg-crimson hover:text-parchment"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => inputRefs.current[tray.type]?.click()}
                  className="mt-5 flex h-36 w-full flex-col items-center justify-center border border-dashed border-ink-muted bg-specimen text-center text-ink-muted transition-colors hover:border-brass hover:text-brass"
                >
                  <Upload size={22} strokeWidth={1.5} />
                  <span className="mt-3 px-3 text-sm font-semibold uppercase tracking-[0.1em]">
                    Drop {tray.hint} or click to browse
                  </span>
                </button>
              )}

              <input
                ref={(element) => {
                  inputRefs.current[tray.type] = element;
                }}
                type="file"
                accept={tray.accept}
                className="hidden"
                onChange={(event) => handleFileChange(event, tray.type)}
              />
            </div>
          );
        })}
      </div>

      {isIngesting ? (
        <p className="border-t border-ink px-6 py-4 text-sm font-semibold uppercase tracking-[0.12em] text-brass md:px-8">
          Stitching organs…
        </p>
      ) : null}

      {rawOrgan ? (
        <RawDataModal organ={rawOrgan} onClose={() => setRawOrgan(null)} />
      ) : null}
    </section>
  );
}