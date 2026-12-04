"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Download, X } from "lucide-react";

import {
  downloadTextFile,
  type KiroSpecBundle,
} from "@/lib/kiroSpecExporter";
import { lockBodyScroll, unlockBodyScroll } from "@/lib/scrollChoreography";

export function KiroSpecModal({
  bundle,
  onClose,
}: {
  bundle: KiroSpecBundle;
  onClose: () => void;
}) {
  const [closing, setClosing] = useState(false);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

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

  const copy = async (path: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedPath(path);
      window.setTimeout(() => setCopiedPath(null), 1500);
    } catch {
      setCopiedPath(null);
    }
  };

  return (
    <div
      className={`galvani-modal-backdrop fixed inset-0 z-[120] flex items-center justify-center bg-ink/80 p-4 md:p-8 ${
        closing ? "is-closing" : ""
      }`}
      role="dialog"
      aria-modal="true"
      aria-label="Kiro Fix Spec"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        className={`galvani-modal-panel flex max-h-[90vh] w-full max-w-5xl flex-col border-2 border-ink bg-specimen shadow-[8px_8px_0_#A16207] ${
          closing ? "is-closing" : ""
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-ink px-6 py-5">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.14em] text-brass">
              .kiro/specs/incident-remediation
            </p>
            <h3 className="mt-1 font-serif text-2xl">Kiro Fix Spec</h3>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                for (const file of bundle.files) {
                  downloadTextFile(file.path, file.content);
                }
              }}
              className="flex items-center gap-2 border border-ink bg-ink px-4 py-2 text-sm font-semibold uppercase tracking-[0.1em] text-parchment hover:bg-brass"
            >
              <Download size={16} /> Download bundle
            </button>
            <button
              type="button"
              onClick={requestClose}
              aria-label="Close Kiro spec"
              className="border border-ink p-2 hover:bg-ink hover:text-parchment"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-6 overflow-auto p-6">
          {bundle.files.map((file) => (
            <section key={file.path} className="border border-ink bg-parchment">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink px-4 py-3">
                <code className="text-sm font-semibold">{file.path}</code>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void copy(file.path, file.content)}
                    className="flex items-center gap-2 border border-ink bg-specimen px-3 py-1.5 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-ink hover:text-parchment"
                  >
                    <Copy size={14} />
                    {copiedPath === file.path ? "Copied" : "Copy"}
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadTextFile(file.path, file.content)}
                    className="flex items-center gap-2 border border-ink bg-specimen px-3 py-1.5 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-ink hover:text-parchment"
                  >
                    <Download size={14} /> .md
                  </button>
                </div>
              </div>
              <pre className="overflow-auto whitespace-pre-wrap p-4 font-mono text-sm leading-relaxed">
                {file.content}
              </pre>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}