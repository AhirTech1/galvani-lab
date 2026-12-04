"use client";

import type { AutopsySession } from "@/types/engine";
import type { NormalizedLog as Log } from "@/types/galvani";

function harTime(startedAt: string, epochMs: number): string {
  const match = startedAt.match(/T(\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)/);
  if (match) {
    const [time, fraction] = match[1].split(".");
    return `${time}.${(fraction ?? "000").padEnd(3, "0")}`;
  }
  return new Date(epochMs).toISOString().slice(11, 23);
}

function logOffsetLabel(log: Log): string {
  const raw = log.rawTimestamp;
  if (typeof raw === "string") {
    const match = raw.match(/([+-]\d{2}:?\d{2})$/);
    if (match) {
      return match[1].includes(":")
        ? match[1]
        : `${match[1].slice(0, 3)}:${match[1].slice(3)}`;
    }
    if (raw.endsWith("Z")) return "Z";
    return "local";
  }
  return "epoch";
}

function statusClass(status: number): string {
  if (status >= 500) return "text-crimson";
  if (status >= 400) return "text-tachycardia";
  return "text-[#15803D]";
}

export function SutureTicker({
  session,
  currentSec,
}: {
  session: AutopsySession | null;
  currentSec: number;
}) {
  if (!session || session.requests.length === 0) {
    return (
      <div className="border border-ink bg-parchment px-4 py-2 font-mono text-sm text-ink-muted">
        Awaiting a correlated suture…
      </div>
    );
  }

  const baseMs = session.vitals[0]
    ? session.vitals[0].epochSec * 1000
    : session.requests[0].startedAtEpochMs;
  const targetMs = baseMs + currentSec * 1000;

  const inSecond = session.requests.filter(
    (request) =>
      request.startedAtEpochMs >= targetMs &&
      request.startedAtEpochMs < targetMs + 1000,
  );
  const stitchedRequests = session.requests.filter((candidate) =>
    session.sutures.some((suture) => suture.requestId === candidate.id),
  );
  const stitchedInSecond = stitchedRequests.filter(
    (request) =>
      request.startedAtEpochMs >= targetMs &&
      request.startedAtEpochMs < targetMs + 1000,
  );
  const request =
    stitchedInSecond[0] ??
    [...stitchedRequests].sort(
      (a, b) =>
        Math.abs(a.startedAtEpochMs - targetMs) -
        Math.abs(b.startedAtEpochMs - targetMs),
    )[0] ??
    inSecond[0] ??
    [...session.requests].sort(
      (a, b) =>
        Math.abs(a.startedAtEpochMs - targetMs) -
        Math.abs(b.startedAtEpochMs - targetMs),
    )[0];

  if (!request) {
    return (
      <div className="border border-ink bg-parchment px-4 py-2 font-mono text-sm text-ink-muted">
        Awaiting a correlated suture…
      </div>
    );
  }

  const suture = session.sutures.find(
    (candidate) => candidate.requestId === request.id,
  );
  const severity: Record<string, number> = {
    fatal: 5,
    error: 4,
    warn: 3,
    info: 2,
    debug: 1,
    trace: 0,
    unknown: 0,
  };
  const stitchedLogs = suture
    ? suture.logIds
        .map((logId) => session.logs.find((candidate) => candidate.id === logId))
        .filter((candidate): candidate is Log => Boolean(candidate))
    : [];
  const log = [...stitchedLogs].sort(
    (a, b) =>
      (severity[b.level] ?? 0) - (severity[a.level] ?? 0) ||
      (b.epochMs ?? 0) - (a.epochMs ?? 0),
  )[0];

  return (
    <div
      className="flex items-center gap-2 overflow-hidden border border-ink bg-parchment px-4 py-2 font-mono text-sm"
      aria-live="polite"
    >
      <span className="shrink-0 text-ink-muted">
        {harTime(request.startedAt, request.startedAtEpochMs)}
      </span>
      <span className="shrink-0 text-ink-muted">·</span>
      <span className="shrink-0 font-semibold">[HAR]</span>
      <span className="shrink-0">
        {request.method} {request.path}
      </span>
      <span className={`shrink-0 font-semibold ${statusClass(request.status)}`}>
        {request.status}
      </span>
      <span className="shrink-0 text-brass">⟷</span>
      {log ? (
        <>
          <span className="shrink-0 font-semibold">
            [LOG {logOffsetLabel(log)}]
          </span>
          <span className="truncate text-ink-muted" title={log.message}>
            {log.message}
          </span>
        </>
      ) : (
        <span className="truncate text-ink-muted">
          no stitched log line at this second
        </span>
      )}
    </div>
  );
}