"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, X } from "lucide-react";

import { lockBodyScroll, unlockBodyScroll } from "@/lib/scrollChoreography";

export function PostmortemModal({
  markdown,
  sessionId,
  onClose,
}: {
  markdown: string;
  sessionId: string;
  onClose: () => void;
}) {
  const [closing, setClosing] = useState(false);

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

  const download = () => {
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `galvani-postmortem-${sessionId}.md`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  return (
    <div
      className={`galvani-modal-backdrop fixed inset-0 z-[120] flex items-center justify-center bg-ink/70 p-4 md:p-8 ${
        closing ? "is-closing" : ""
      }`}
      role="dialog"
      aria-modal="true"
      aria-label="Scrubbed postmortem preview"
    >
      <div
        className={`galvani-modal-panel flex max-h-[90vh] w-full max-w-4xl flex-col border-2 border-ink bg-specimen shadow-[8px_8px_0_#18181B] ${
          closing ? "is-closing" : ""
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-ink px-6 py-5">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.14em] text-brass">
              Sanitized export
            </p>
            <h3 className="mt-1 font-serif text-2xl">Postmortem Preview</h3>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={download}
              className="flex items-center gap-2 border border-ink bg-ink px-4 py-2 text-sm font-semibold uppercase tracking-[0.1em] text-parchment hover:bg-brass"
            >
              <Download size={16} /> Download .md
            </button>
            <button
              type="button"
              onClick={requestClose}
              aria-label="Close preview"
              className="border border-ink p-2 hover:bg-ink hover:text-parchment"
            >
              <X size={18} />
            </button>
          </div>
        </div>
        <pre className="flex-1 overflow-auto whitespace-pre-wrap p-6 font-mono text-sm leading-relaxed">
          {markdown}
        </pre>
      </div>
    </div>
  );
}