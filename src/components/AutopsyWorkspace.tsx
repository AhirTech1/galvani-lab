"use client";

import { useMemo, type CSSProperties } from "react";
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ExternalLink, Play, ShieldCheck, Skull } from "lucide-react";

import type { AnomalyReport } from "@/types/galvani";
import type { AutopsySession } from "@/types/engine";

interface AutopsyWorkspaceProps {
  session: AutopsySession | null;
  currentSec: number;
  liveSync: boolean;
  onToggleLiveSync: () => void;
  onJumpToEpochMs: (epochMs: number) => void;
}

const NODE_STYLE: CSSProperties = {
  background: "#FAF8F3",
  color: "#18181B",
  border: "1px solid #27272A",
  borderRadius: 0,
  padding: 10,
  width: 220,
  fontFamily: "var(--font-jetbrains-mono), monospace",
  fontSize: 14,
  whiteSpace: "pre-line",
  lineHeight: 1.45,
};

const HEALTHY = "#15803D";
const OVERLOAD = "#D97706";
const CRASH = "#B91C1C";

function buildAnatomicalGraph(
  session: AutopsySession,
  currentSec: number,
  liveSync: boolean,
): { nodes: Node[]; edges: Edge[] } {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const bucket = session.vitals[Math.floor(currentSec)];
  const liveStatus = liveSync ? (bucket?.status ?? "healthy") : null;

  const colorFor = (hasFailure: boolean): string => {
    if (liveStatus === "flatline") return CRASH;
    if (liveStatus === "tachycardia") return OVERLOAD;
    if (liveStatus === "healthy") return HEALTHY;
    return hasFailure ? CRASH : HEALTHY;
  };

  const logsByRequestId = new Map<string, string[]>();
  for (const log of session.logs) {
    if (!log.requestId || !log.service) continue;
    const services = logsByRequestId.get(log.requestId) ?? [];
    services.push(log.service);
    logsByRequestId.set(log.requestId, services);
  }

  const endpointMap = new Map<
    string,
    {
      method: string;
      path: string;
      count: number;
      errors: number;
      services: Set<string>;
    }
  >();

  for (const request of session.requests) {
    const key = `${request.method} ${request.path}`;
    const entry = endpointMap.get(key) ?? {
      method: request.method,
      path: request.path,
      count: 0,
      errors: 0,
      services: new Set<string>(),
    };
    entry.count += 1;
    if (request.status >= 500 || request.status === 429) entry.errors += 1;
    if (request.requestId) {
      for (const service of logsByRequestId.get(request.requestId) ?? []) {
        entry.services.add(service);
      }
    }
    endpointMap.set(key, entry);
  }

  const endpoints = [...endpointMap.entries()]
    .map(([key, value]) => ({ key, ...value }))
    .sort((a, b) => b.errors - a.errors || b.count - a.count)
    .slice(0, 6);

  const serviceMap = new Map<string, { count: number; errors: number }>();
  for (const log of session.logs) {
    if (!log.service) continue;
    const entry = serviceMap.get(log.service) ?? { count: 0, errors: 0 };
    entry.count += 1;
    if (
      log.level === "error" ||
      log.level === "fatal" ||
      (log.status ?? 0) >= 500
    ) {
      entry.errors += 1;
    }
    serviceMap.set(log.service, entry);
  }
  const services = [...serviceMap.entries()]
    .map(([name, value]) => ({ name, ...value }))
    .sort((a, b) => b.errors - a.errors || b.count - a.count)
    .slice(0, 4);

  if (services.length === 0 && endpoints.some((endpoint) => endpoint.errors > 0)) {
    services.push({ name: "upstream-service", count: 0, errors: 1 });
  }

  const configs = session.configFindings.slice(0, 4);
  const serviceIds = new Map<string, string>();
  services.forEach((service, index) => {
    serviceIds.set(service.name, `service-${index}`);
  });

  const browserColor = colorFor(false);
  nodes.push({
    id: "browser",
    position: { x: 0, y: Math.max(60, (endpoints.length - 1) * 45) },
    data: { label: `BROWSER / HAR\n${session.stats.totalRequests} requests` },
    style: { ...NODE_STYLE, borderColor: browserColor, borderWidth: 2 },
  });

  endpoints.forEach((endpoint, index) => {
    const id = `endpoint-${index}`;
    const color = colorFor(endpoint.errors > 0);
    nodes.push({
      id,
      position: { x: 280, y: index * 100 },
      data: {
        label: `${endpoint.method} ${endpoint.path}\n${endpoint.count} req · ${endpoint.errors} err`,
      },
      style: { ...NODE_STYLE, borderColor: color },
    });
    edges.push({
      id: `edge-browser-${id}`,
      source: "browser",
      target: id,
      animated: liveSync ? liveStatus === "flatline" : endpoint.errors > 0,
      style: {
        stroke: color,
        strokeWidth: endpoint.errors > 0 ? 2 : 1,
      },
      markerEnd: { type: MarkerType.ArrowClosed, color },
    });
  });

  services.forEach((service, index) => {
    const id = `service-${index}`;
    const color = colorFor(service.errors > 0);
    nodes.push({
      id,
      position: { x: 580, y: index * 110 + 20 },
      data: {
        label: `${service.name}\n${service.errors} error line(s)`,
      },
      style: { ...NODE_STYLE, borderColor: color },
    });
  });

  endpoints.forEach((endpoint, index) => {
    const targetServices =
      endpoint.services.size > 0
        ? [...endpoint.services]
        : endpoint.errors > 0 && services[0]
          ? [services[0].name]
          : [];
    for (const serviceName of targetServices) {
      const targetId = serviceIds.get(serviceName);
      if (!targetId) continue;
      const color = colorFor(endpoint.errors > 0);
      edges.push({
        id: `edge-endpoint-${index}-${targetId}`,
        source: `endpoint-${index}`,
        target: targetId,
        animated: liveSync ? liveStatus === "flatline" : endpoint.errors > 0,
        style: {
          stroke: color,
          strokeWidth: endpoint.errors > 0 ? 2 : 1,
        },
        markerEnd: { type: MarkerType.ArrowClosed, color },
      });
    }
  });

  configs.forEach((finding, index) => {
    const id = `config-${index}`;
    const severe =
      finding.severity === "critical" || finding.severity === "high";
    const color = colorFor(severe);
    nodes.push({
      id,
      position: { x: 880, y: index * 115 + 10 },
      data: {
        label: `${finding.key}\n${finding.severity.toUpperCase()} · ${finding.ruleId}`,
      },
      style: { ...NODE_STYLE, borderColor: color },
    });

    const sources = services.filter((service) => service.errors > 0);
    const connected = sources.length > 0 ? sources : services.slice(0, 1);
    if (connected.length === 0) {
      edges.push({
        id: `edge-browser-${id}`,
        source: "browser",
        target: id,
        animated: liveSync ? liveStatus === "flatline" : severe,
        style: { stroke: color },
      });
    }
    for (const service of connected) {
      const sourceId = serviceIds.get(service.name);
      if (!sourceId) continue;
      edges.push({
        id: `edge-${sourceId}-${id}`,
        source: sourceId,
        target: id,
        animated: liveSync ? liveStatus === "flatline" : severe,
        style: {
          stroke: color,
          strokeWidth: 1.5,
          strokeDasharray: "6 4",
        },
        markerEnd: { type: MarkerType.ArrowClosed, color },
      });
    }
  });

  return { nodes, edges };
}

function severityClasses(severity: AnomalyReport["severity"]): string {
  if (severity === "critical" || severity === "high") {
    return "border-crimson text-crimson";
  }
  if (severity === "medium") return "border-brass text-brass";
  return "border-ink text-ink-muted";
}

function CauseOfDeathCard({
  anomaly,
  session,
  onJump,
}: {
  anomaly: AnomalyReport;
  session: AutopsySession;
  onJump: (epochMs: number) => void;
}) {
  const request = session.requests.find(
    (candidate) => candidate.id === anomaly.requestIds[0],
  );
  const endpoint = request
    ? `${request.method} ${request.path}`
    : anomaly.configFindingIds.length > 0
      ? "Configuration layer"
      : "Multiple endpoints";

  return (
    <article className="border border-ink bg-specimen p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <span
          className={`border px-3 py-1 text-sm font-bold uppercase tracking-[0.12em] ${severityClasses(
            anomaly.severity,
          )}`}
        >
          {anomaly.severity}
        </span>
        <span className="text-sm uppercase tracking-[0.1em] text-ink-muted">
          {(anomaly.confidence * 100).toFixed(0)}% confidence
        </span>
      </div>

      <h3 className="mt-4 font-serif text-xl leading-snug">{anomaly.title}</h3>
      <p className="mt-2 text-sm font-semibold uppercase tracking-[0.1em] text-brass">
        {endpoint}
      </p>
      <p className="mt-3 text-base leading-relaxed text-ink-muted">
        {anomaly.summary}
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {session.redactions.length > 0 ? (
          <span className="inline-flex items-center gap-2 border border-crimson px-3 py-1 text-sm font-semibold uppercase tracking-[0.1em] text-crimson">
            <ShieldCheck size={14} /> Redacted secret
          </span>
        ) : null}
        <span className="border border-ink px-3 py-1 text-sm uppercase tracking-[0.1em] text-ink-muted">
          {anomaly.kind}
        </span>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-ink/20 pt-4">
        <span className="text-sm text-ink-muted">
          {new Date(anomaly.window.startEpochMs)
            .toISOString()
            .slice(11, 23)}{" "}
          · {anomaly.window.durationSeconds}s
        </span>
        <button
          type="button"
          onClick={() => onJump(anomaly.window.startEpochMs)}
          className="flex items-center gap-2 border border-ink bg-ink px-4 py-2 text-sm font-semibold uppercase tracking-[0.1em] text-parchment hover:bg-brass"
        >
          <Play size={14} /> Jump to timestamp
        </button>
      </div>
    </article>
  );
}

export function AutopsyWorkspace({
  session,
  currentSec,
  liveSync,
  onToggleLiveSync,
  onJumpToEpochMs,
}: AutopsyWorkspaceProps) {
  const graph = useMemo(
    () =>
      session
        ? buildAnatomicalGraph(session, currentSec, liveSync)
        : { nodes: [], edges: [] },
    [session, currentSec, liveSync],
  );

  return (
    <section className="border border-ink bg-specimen">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-ink px-6 py-5 md:px-8">
        <div>
          <h2 className="font-serif text-2xl">Autopsy & Living Graph</h2>
          <p className="mt-1 text-base text-ink-muted">
            Ranked causes and a dependency graph that breathes with the ECG.
          </p>
        </div>
        <button
          type="button"
          onClick={onToggleLiveSync}
          className={`border px-4 py-2 text-sm font-semibold uppercase tracking-[0.1em] ${
            liveSync
              ? "border-brass bg-brass text-parchment"
              : "border-ink bg-parchment text-ink hover:bg-ink hover:text-parchment"
          }`}
        >
          {liveSync ? "Live Sync" : "Full Summary"}
        </button>
      </div>

      {!session ? (
        <div className="flex min-h-64 flex-col items-center justify-center p-10 text-center">
          <Skull size={32} strokeWidth={1.25} className="text-ink-muted" />
          <p className="mt-4 font-serif text-2xl">The table is empty.</p>
          <p className="mt-2 max-w-xl text-base text-ink-muted">
            Load a pre-loaded incident or drop organs into the intake trays to
            begin the autopsy.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-6 p-6 md:p-8 lg:grid-cols-12">
          <div className="lg:col-span-5" data-tour="tour-causes">
            <div className="border border-ink bg-parchment">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink px-6 py-4">
                <h3 className="font-serif text-xl">Cause of Death</h3>
                <span className="text-sm uppercase tracking-[0.1em] text-ink-muted">
                  {session.anomalies.length} ranked finding(s)
                </span>
              </div>
              <div className="space-y-5 p-6">
                {session.anomalies.length === 0 ? (
                  <p className="p-4 text-center text-base text-ink-muted">
                    No anomalies exceeded detector thresholds.
                  </p>
                ) : (
                  session.anomalies.map((anomaly, anomalyIndex) => (
                    <div
                      key={`${session.sessionId}-${anomaly.id}`}
                      className="galvani-stagger-in"
                      style={{ animationDelay: `${anomalyIndex * 60}ms` }}
                    >
                      <CauseOfDeathCard
                        anomaly={anomaly}
                        session={session}
                        onJump={onJumpToEpochMs}
                      />
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <div className="min-w-0 lg:col-span-7" data-tour="tour-graph">
            <div className="border border-ink bg-parchment">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink px-6 py-4">
                <h3 className="font-serif text-xl">
                  Anatomical Dependency Graph
                </h3>
                <span className="flex items-center gap-2 text-sm uppercase tracking-[0.1em] text-ink-muted">
                  <ExternalLink size={14} /> Browser → API → Service → Config
                </span>
              </div>
              <div className="h-[460px] bg-parchment">
                <ReactFlow
                  nodes={graph.nodes}
                  edges={graph.edges}
                  fitView
                  fitViewOptions={{ padding: 0.2 }}
                  minZoom={0.25}
                  maxZoom={1.5}
                  nodesDraggable={false}
                  nodesConnectable={false}
                  elementsSelectable={false}
                  proOptions={{ hideAttribution: true }}
                >
                  <Background color="#D6D3CB" gap={18} />
                  <Controls showInteractive={false} />
                </ReactFlow>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}