"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AutopsyWorkspace } from "@/components/AutopsyWorkspace";
import { GalvanicOscilloscope } from "@/components/GalvanicOscilloscope";
import { GuidedTour } from "@/components/GuidedTour";
import { KiroSpecModal } from "@/components/KiroSpecModal";
import { LabTabs, type LabTabId } from "@/components/LabTabs";
import { OperatingTable } from "@/components/OperatingTable";
import { OrganTransplant } from "@/components/OrganTransplant";
import { PostmortemModal } from "@/components/PostmortemModal";
import { SpecimenHeader } from "@/components/SpecimenHeader";
import { SqlConsole } from "@/components/SqlConsole";
import { ecgAudio } from "@/lib/ecgAudio";
import {
  createFallbackManifest,
  fetchCadaverManifest,
  generatePostmortemMarkdown,
  ingestOrgans,
  loadCadaverOrgans,
  organFromUpload,
} from "@/lib/galvaniClient";
import { generateKiroFixSpec } from "@/lib/kiroSpecExporter";
import {
  scrollToMonitorAndPulse,
  scrollToTarget,
  scrollToTop,
} from "@/lib/scrollChoreography";
import type { TransplantResult } from "@/lib/transplantSimulator";
import type { AutopsySession } from "@/types/engine";
import type {
  CadaverBundle,
  CadaverManifest,
  OrganFile,
  OrganFileType,
} from "@/types/galvani";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function GalvaniApp() {
  const [manifest, setManifest] = useState<CadaverManifest>(() =>
    createFallbackManifest(),
  );
  const [organs, setOrgans] = useState<OrganFile[]>([]);
  const [session, setSession] = useState<AutopsySession | null>(null);
  const [activeCadaverId, setActiveCadaverId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [tourOpen, setTourOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<LabTabId>("table");
  const [liveSync, setLiveSync] = useState(true);
  const [transplantResult, setTransplantResult] =
    useState<TransplantResult | null>(null);
  const [compareMode, setCompareMode] = useState(false);
  const [postmortemOpen, setPostmortemOpen] = useState(false);
  const [kiroOpen, setKiroOpen] = useState(false);

  const playheadRef = useRef(0);
  const ingestToken = useRef(0);
  const didInit = useRef(false);

  const runIngest = useCallback(
    async (nextOrgans: OrganFile[], sessionId?: string) => {
      const token = ++ingestToken.current;
      setIsLoading(true);
      setError(null);
      setIsPlaying(false);
      setTransplantResult(null);
      setCompareMode(false);
      try {
        const nextSession = await ingestOrgans(
          nextOrgans,
          sessionId ? { sessionId } : undefined,
        );
        if (token !== ingestToken.current) return;
        setSession(nextSession);
        playheadRef.current = 0;
        setPlayheadSec(0);
      } catch (ingestError) {
        if (token !== ingestToken.current) return;
        setError(`Ingest failed: ${errorMessage(ingestError)}`);
      } finally {
        if (token === ingestToken.current) setIsLoading(false);
      }
    },
    [],
  );

  const handleSelectCadaver = useCallback(
    async (bundle: CadaverBundle, userInitiated = false) => {
      if (userInitiated && !tourOpen) {
        setActiveTab("table");
        scrollToTarget('[data-tour="tour-table"]', "start");
      }
      setActiveCadaverId(bundle.id);
      setIsLoading(true);
      setError(null);
      setIsPlaying(false);
      try {
        const cadaverOrgans = await loadCadaverOrgans(bundle);
        setOrgans(cadaverOrgans);
        await runIngest(cadaverOrgans, `cadaver-${bundle.id}`);
      } catch (loadError) {
        setError(`Could not load ${bundle.name}: ${errorMessage(loadError)}`);
        setIsLoading(false);
      }
    },
    [runIngest, tourOpen],
  );

  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;

    // NOTE: do not gate this on a cleanup flag. Next dev (React StrictMode)
    // runs effects twice; the first async fetch must still be allowed to
    // hydrate the header after the strict cleanup/re-run cycle.
    void (async () => {
      try {
        const loadedManifest = await fetchCadaverManifest();
        setManifest(loadedManifest);
        const firstCadaver = loadedManifest.cadavers[0];
        if (firstCadaver) await handleSelectCadaver(firstCadaver);
      } catch (manifestError) {
        // The built-in catalog remains interactive; surface the failure.
        setError(
          `Could not refresh cadaver manifest (using built-in index): ${errorMessage(manifestError)}`,
        );
      }
    })();
  }, [handleSelectCadaver]);

  const openTour = useCallback(() => {
    scrollToTop();
    setTourOpen(true);
  }, []);
  const closeTour = useCallback(() => setTourOpen(false), []);

  const ensureCadaver = useCallback(() => {
    if (organs.length > 0 || session || isLoading) return;
    const firstCadaver = manifest.cadavers[0];
    if (firstCadaver) void handleSelectCadaver(firstCadaver);
  }, [handleSelectCadaver, isLoading, manifest, organs.length, session]);

  const handleRestart = useCallback(() => {
    if (!session) return;
    ecgAudio.arm();
    ecgAudio.setMuted(isMuted);
    playheadRef.current = 0;
    setPlayheadSec(0);
    setIsPlaying(true);
  }, [isMuted, session]);

  useEffect(() => {
    if (!isPlaying || !session) return;

    let frame = 0;
    let last = performance.now();

    const tick = (now: number) => {
      const deltaSec = (now - last) / 1000;
      last = now;
      const duration = session.stats.durationSec;
      const next = playheadRef.current + deltaSec;

      if (next >= duration) {
        playheadRef.current = duration;
        setPlayheadSec(duration);
        setIsPlaying(false);
        return;
      }

      playheadRef.current = next;
      setPlayheadSec(next);
      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [isPlaying, session]);

  const handleFileSelected = useCallback(
    async (type: OrganFileType, file: File) => {
      try {
        const organ = await organFromUpload(file, type);
        const nextOrgans = [
          ...organs.filter((candidate) => candidate.type !== type),
          organ,
        ];
        setOrgans(nextOrgans);
        setActiveCadaverId(null);
        await runIngest(nextOrgans);
      } catch (uploadError) {
        setError(`Could not read ${file.name}: ${errorMessage(uploadError)}`);
      }
    },
    [organs, runIngest],
  );

  const handleRemoveOrgan = useCallback(
    (organId: string) => {
      const nextOrgans = organs.filter((organ) => organ.id !== organId);
      setOrgans(nextOrgans);
      setActiveCadaverId(null);
      if (nextOrgans.length === 0) {
        setSession(null);
        setIsPlaying(false);
        playheadRef.current = 0;
        setPlayheadSec(0);
      } else {
        void runIngest(nextOrgans);
      }
    },
    [organs, runIngest],
  );

  const handleTogglePlay = useCallback(() => {
    if (!session) return;
    if (playheadRef.current >= session.stats.durationSec) {
      playheadRef.current = 0;
      setPlayheadSec(0);
    }
    setIsPlaying((playing) => !playing);
  }, [session]);

  const handleSeek = useCallback(
    (seconds: number) => {
      const duration = session?.stats.durationSec ?? 0;
      const clamped = Math.max(0, Math.min(seconds, duration));
      playheadRef.current = clamped;
      setPlayheadSec(clamped);
    },
    [session],
  );

  const handleJumpToEpochMs = useCallback(
    (epochMs: number) => {
      if (!session) return;
      ecgAudio.arm();
      ecgAudio.setMuted(isMuted);
      const baseEpochMs = session.vitals[0]
        ? session.vitals[0].epochSec * 1000
        : epochMs;
      const offsetSec = Math.max(0, (epochMs - baseEpochMs) / 1000);
      const clamped = Math.min(offsetSec, session.stats.durationSec);
      playheadRef.current = clamped;
      setPlayheadSec(clamped);
      setIsPlaying(true);
      window.dispatchEvent(new CustomEvent("galvani:jump-to-monitor"));
      scrollToMonitorAndPulse();
    },
    [isMuted, session],
  );

  const handleTransplant = useCallback(
    (result: TransplantResult) => {
      setTransplantResult(result);
      setCompareMode(true);
      ecgAudio.arm();
      ecgAudio.setMuted(isMuted);
      playheadRef.current = 0;
      setPlayheadSec(0);
      setIsPlaying(true);
      scrollToMonitorAndPulse();
    },
    [isMuted],
  );

  const handleResetTransplant = useCallback(() => {
    setTransplantResult(null);
    setCompareMode(false);
  }, []);

  const kiroBundle = useMemo(
    () =>
      session ? generateKiroFixSpec(session, transplantResult) : null,
    [session, transplantResult],
  );

  const tabs = [
    {
      id: "table" as const,
      label: "01 · Operating Table",
      count: `${organs.length}/3`,
    },
    {
      id: "autopsy" as const,
      label: "02 · Autopsy & Graph",
      count: session?.anomalies.length ?? 0,
    },
    {
      id: "transplant" as const,
      label: "03 · Organ Transplant ⚡",
      count: transplantResult ? "REVIVED" : "READY",
    },
    {
      id: "sql" as const,
      label: "04 · SQL Console",
      count: session?.requests.length ?? 0,
    },
  ];

  const durationSec = session?.stats.durationSec ?? 0;

  return (
    <div className="min-h-screen bg-parchment">
      <SpecimenHeader
        cadavers={manifest.cadavers}
        activeCadaverId={activeCadaverId}
        isLoading={isLoading}
        canExport={session !== null}
        onSelectCadaver={(bundle) => void handleSelectCadaver(bundle, true)}
        onOpenTour={openTour}
        onExportPostmortem={() => setPostmortemOpen(true)}
        onExportKiroSpec={() => setKiroOpen(true)}
      />

      <main
        className={`mx-auto max-w-[1600px] space-y-6 px-6 pt-6 md:px-10 ${
          tourOpen ? "pb-64" : "pb-10"
        }`}
      >
        {error ? (
          <div className="border border-crimson bg-crimson/10 px-5 py-4 text-sm text-crimson">
            {error}
          </div>
        ) : null}

        <GalvanicOscilloscope
          session={session}
          vitals={session?.vitals ?? []}
          durationSec={durationSec}
          playheadSec={playheadSec}
          isPlaying={isPlaying}
          isMuted={isMuted}
          hasSession={session !== null}
          hasOrgans={organs.length > 0}
          sessionId={session?.sessionId ?? null}
          compareMode={compareMode && transplantResult !== null}
          revivedVitals={transplantResult?.simulatedVitals ?? []}
          onToggleCompare={() => setCompareMode((value) => !value)}
          onTogglePlay={handleTogglePlay}
          onRestart={handleRestart}
          onToggleMute={() => setIsMuted((muted) => !muted)}
          onSeek={handleSeek}
        />

        <LabTabs active={activeTab} tabs={tabs} onChange={setActiveTab}>
          {activeTab === "table" ? (
            <div data-tour="tour-tab-table">
              <OperatingTable
                organs={organs}
                redactions={session?.redactions ?? []}
                isIngesting={isLoading}
                onFileSelected={(type, file) =>
                  void handleFileSelected(type, file)
                }
                onRemoveOrgan={handleRemoveOrgan}
              />
            </div>
          ) : null}

          {activeTab === "autopsy" ? (
            <div data-tour="tour-tab-autopsy">
              <AutopsyWorkspace
                session={session}
                currentSec={playheadSec}
                liveSync={liveSync}
                onToggleLiveSync={() => setLiveSync((value) => !value)}
                onJumpToEpochMs={handleJumpToEpochMs}
              />
            </div>
          ) : null}

          {activeTab === "transplant" ? (
            <div data-tour="tour-tab-transplant">
              <OrganTransplant
                session={session}
                result={transplantResult}
                onTransplant={handleTransplant}
                onReset={handleResetTransplant}
              />
            </div>
          ) : null}

          {activeTab === "sql" ? (
            <div data-tour="tour-tab-sql">
              <SqlConsole session={session} />
            </div>
          ) : null}
        </LabTabs>
      </main>

      <GuidedTour
        open={tourOpen}
        dataReady={session !== null}
        onOpen={openTour}
        onClose={closeTour}
        onEnsureCadaver={ensureCadaver}
        onTabChange={setActiveTab}
      />

      {postmortemOpen && session ? (
        <PostmortemModal
          markdown={generatePostmortemMarkdown(session)}
          sessionId={session.sessionId}
          onClose={() => setPostmortemOpen(false)}
        />
      ) : null}

      {kiroOpen && kiroBundle ? (
        <KiroSpecModal
          bundle={kiroBundle}
          onClose={() => setKiroOpen(false)}
        />
      ) : null}
    </div>
  );
}