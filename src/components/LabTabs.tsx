"use client";

import type { ReactNode } from "react";

export type LabTabId = "table" | "autopsy" | "transplant" | "sql";

export interface LabTabDefinition {
  id: LabTabId;
  label: string;
  count: string | number;
}

interface LabTabsProps {
  active: LabTabId;
  tabs: LabTabDefinition[];
  onChange: (tab: LabTabId) => void;
  children: ReactNode;
}

export function LabTabs({ active, tabs, onChange, children }: LabTabsProps) {
  return (
    <div>
      <div
        className="grid grid-cols-2 border border-ink lg:grid-cols-4"
        role="tablist"
        aria-label="Laboratory workspaces"
      >
        {tabs.map((tab) => {
          const selected = tab.id === active;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onChange(tab.id)}
              className={`flex items-center justify-between gap-3 border-b border-ink px-4 py-4 text-left text-sm font-semibold uppercase tracking-[0.08em] transition-colors lg:border-b-0 lg:border-r lg:last:border-r-0 ${
                selected
                  ? "bg-ink text-parchment"
                  : "bg-specimen text-ink hover:bg-parchment"
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`border px-2 py-0.5 text-sm font-semibold ${
                  selected
                    ? "border-parchment/50 text-parchment"
                    : "border-ink text-ink-muted"
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>
      <div className="border border-t-0 border-ink bg-specimen">
        <div key={active} className="galvani-tab-panel">
          {children}
        </div>
      </div>
    </div>
  );
}