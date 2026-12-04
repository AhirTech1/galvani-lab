"use client";

import { useEffect, useRef, useState } from "react";
import { RotateCcw, Volume2, VolumeX } from "lucide-react";

import { SutureTicker } from "@/components/SutureTicker";
import { ecgAudio } from "@/lib/ecgAudio";
import type { AutopsySession, VitalBucket } from "@/types/engine";

interface GalvanicOscilloscopeProps {
  session: AutopsySession | null;
  vitals: VitalBucket[];
  durationSec: number;
  playheadSec: number;
  isPlaying: boolean;
  isMuted: boolean;
  hasSession: boolean;
  hasOrgans: boolean;
  sessionId: string | null;
  compareMode?: boolean;
  revivedVitals?: VitalBucket[];
  onToggleCompare?: () => void;
  onTogglePlay: () => void;
  onRestart: () => void;
  onToggleMute: () => void;
  onSeek: (seconds: number) => void;
}

interface SceneState {
  vitals: VitalBucket[];
  durationSec: number;
  playheadSec: number;
  isPlaying: boolean;
  hasSession: boolean;
  compareMode: boolean;
  revivedVitals: VitalBucket[];
}

const PHOSPHOR = "#34D399";
const AMBER = "#D97706";
const CRIMSON = "#EF4444";

function statusColor(status: VitalBucket["status"]): string {
  if (status === "flatline") return CRIMSON;
  if (status === "tachycardia") return AMBER;
  return PHOSPHOR;
}

function displayBpm(bucket: VitalBucket | undefined): number {
  if (!bucket) return 0;
  if (bucket.status === "flatline") return 0;
  const seed = Math.abs(Math.round(bucket.bpm));
  if (bucket.status === "tachycardia") {
    return 125 + ((seed * 7) % 36);
  }
  return 68 + ((seed * 5) % 17);
}

function statusReadout(bucket: VitalBucket | undefined): string {
  if (!bucket) return "STANDBY";
  if (bucket.status === "flatline") return "0 BPM · FLATLINE";
  if (bucket.status === "tachycardia") {
    return `SPIKE · ${displayBpm(bucket)} BPM`;
  }
  return `HEALTHY · ${displayBpm(bucket)} BPM`;
}

function formatTime(seconds: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

function gaussian(x: number, mu: number, sigma: number): number {
  const delta = (x - mu) / sigma;
  return Math.exp(-0.5 * delta * delta);
}

function ecgValue(
  phase: number,
  status: VitalBucket["status"],
  timeSec: number,
): number {
  if (status === "flatline") {
    // A true flatline, interrupted by a brief erratic crash glitch every few
    // seconds. The rest of the trace sits exactly on the baseline.
    const cycle = ((timeSec % 4.5) + 4.5) % 4.5;
    if (cycle < 0.18) {
      return Math.sin(cycle * 95) * 0.5 * (1 - cycle / 0.18);
    }
    return 0;
  }

  const p = phase;
  const wave =
    0.12 * gaussian(p, 0.16, 0.025) -
    0.16 * gaussian(p, 0.31, 0.012) +
    1.0 * gaussian(p, 0.355, 0.009) -
    0.32 * gaussian(p, 0.395, 0.011) +
    0.26 * gaussian(p, 0.58, 0.045);

  return status === "tachycardia" ? wave * 0.82 : wave;
}

function bucketAtTime(
  vitals: VitalBucket[],
  timeSec: number,
): VitalBucket | undefined {
  if (timeSec < 0) return undefined;
  return vitals[Math.floor(timeSec)];
}

interface TraceStyle {
  colorOverride?: string;
  dashed?: boolean;
  alpha?: number;
  drawDot?: boolean;
}

function drawEcgTrace(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: SceneState,
  vitals: VitalBucket[],
  style: TraceStyle = {},
): void {
  const mid = height * 0.58;
  const windowSec = 7;
  const amplitude = height * 0.32;
  const start = state.playheadSec - windowSec;

  let path: Path2D | null = null;
  let currentColor = "";
  let lastY = mid;
  let lastColor: string = PHOSPHOR;

  const flush = () => {
    if (!path || !currentColor) return;
    ctx.save();
    ctx.globalAlpha = style.alpha ?? 1;
    if (style.dashed) ctx.setLineDash([6, 5]);
    ctx.strokeStyle = currentColor;
    ctx.shadowColor = currentColor;
    ctx.shadowBlur = style.dashed ? 0 : 7;
    ctx.lineWidth = style.dashed ? 1.2 : 1.8;
    ctx.stroke(path);
    ctx.restore();
  };

  for (let x = 0; x <= width; x += 2) {
    const time = start + (x / width) * windowSec;
    const bucket = bucketAtTime(vitals, time);
    const inRange = time >= 0 && time <= state.durationSec;
    const status = bucket?.status ?? "healthy";
    const bpm = displayBpm(bucket);
    const phase =
      status === "flatline"
        ? 0
        : bpm > 0
          ? ((time * bpm) / 60) % 1
          : 0;
    const value = inRange ? ecgValue(phase, status, time) : 0;
    const y = mid - value * amplitude;
    const color = inRange
      ? (style.colorOverride ?? statusColor(status))
      : "rgba(52, 211, 153, 0.25)";

    if (!path || color !== currentColor) {
      flush();
      path = new Path2D();
      path.moveTo(x, y);
      currentColor = color;
    } else {
      path.lineTo(x, y);
    }
    lastY = y;
    lastColor = color;
  }
  flush();

  if (style.drawDot !== false) {
    ctx.save();
    ctx.fillStyle = lastColor;
    ctx.shadowColor = lastColor;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.arc(width - 2, lastY, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawScene(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: SceneState,
  ghostVitals: VitalBucket[],
  revivedVitals: VitalBucket[],
): void {
  ctx.fillStyle = "#0B120E";
  ctx.fillRect(0, 0, width, height);

  // Crisp phosphor graticule.
  ctx.strokeStyle = "#132A1E";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= width; x += 24) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (let y = 0; y <= height; y += 24) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();

  const mid = height * 0.58;
  ctx.strokeStyle = "rgba(52, 211, 153, 0.35)";
  ctx.beginPath();
  ctx.moveTo(0, mid);
  ctx.lineTo(width, mid);
  ctx.stroke();

  const liveVitals =
    state.compareMode && revivedVitals.length > 0
      ? revivedVitals
      : state.vitals;
  const currentBucket = bucketAtTime(liveVitals, state.playheadSec);
  const readout = state.hasSession
    ? statusReadout(currentBucket)
    : "STANDBY";
  const readoutColor = state.hasSession
    ? statusColor(currentBucket?.status ?? "healthy")
    : PHOSPHOR;

  // Only the two required HUD readouts live inside the CRT.
  ctx.font = "14px monospace";
  ctx.textAlign = "left";
  ctx.fillStyle = "rgba(250, 248, 243, 0.9)";
  ctx.fillText(
    `${formatTime(state.playheadSec)} / ${formatTime(state.durationSec)}`,
    12,
    22,
  );
  ctx.textAlign = "right";
  ctx.fillStyle = readoutColor;
  ctx.fillText(readout, width - 12, 22);

  if (!state.hasSession || liveVitals.length === 0) {
    return;
  }

  if (state.compareMode && ghostVitals.length > 0) {
    drawEcgTrace(ctx, width, height, state, ghostVitals, {
      colorOverride: "rgba(239, 68, 68, 0.65)",
      dashed: true,
      alpha: 0.55,
      drawDot: false,
    });
  }

  drawEcgTrace(ctx, width, height, state, liveVitals);
}

export function GalvanicOscilloscope({
  session,
  vitals,
  durationSec,
  playheadSec,
  isPlaying,
  isMuted,
  hasSession,
  hasOrgans,
  sessionId,
  compareMode = false,
  revivedVitals = [],
  onToggleCompare,
  onTogglePlay,
  onRestart,
  onToggleMute,
  onSeek,
}: GalvanicOscilloscopeProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sizeRef = useRef({ width: 640, height: 180, dpr: 1 });
  const [hasActivated, setHasActivated] = useState(false);
  const [arcFlash, setArcFlash] = useState(false);
  const wasPlaying = useRef(false);

  useEffect(() => {
    setHasActivated(false);
  }, [hasOrgans, sessionId]);

  useEffect(() => {
    if (isPlaying && !wasPlaying.current) {
      setArcFlash(true);
      const timer = window.setTimeout(() => setArcFlash(false), 380);
      wasPlaying.current = true;
      return () => window.clearTimeout(timer);
    }
    if (!isPlaying) {
      wasPlaying.current = false;
      setArcFlash(false);
    }
  }, [isPlaying]);

  const cueActive = hasOrgans && hasSession && !hasActivated && !isPlaying;
  const sceneRef = useRef<SceneState>({
    vitals,
    durationSec,
    playheadSec,
    isPlaying,
    hasSession,
    compareMode,
    revivedVitals,
  });

  sceneRef.current = {
    vitals,
    durationSec,
    playheadSec,
    isPlaying,
    hasSession,
    compareMode,
    revivedVitals,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.floor(container.clientWidth));
      const height = Math.max(1, Math.floor(container.clientHeight));
      sizeRef.current = { width, height, dpr };
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(resize)
        : null;
    observer?.observe(container);
    return () => observer?.disconnect();
  }, []);

  useEffect(() => {
    let frame = 0;
    const render = () => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) {
        const { width, height } = sizeRef.current;
        const scene = sceneRef.current;
        drawScene(
          ctx,
          width,
          height,
          scene,
          scene.vitals,
          scene.revivedVitals,
        );
        const audioVitals =
          scene.compareMode && scene.revivedVitals.length > 0
            ? scene.revivedVitals
            : scene.vitals;
        const audioBucket = bucketAtTime(audioVitals, scene.playheadSec);
        ecgAudio.tick(
          audioBucket
            ? {
                ...audioBucket,
                bpm:
                  audioBucket.status === "flatline"
                    ? 1
                    : displayBpm(audioBucket),
              }
            : undefined,
          scene.isPlaying,
        );
      }
      frame = requestAnimationFrame(render);
    };
    frame = requestAnimationFrame(render);
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    ecgAudio.setMuted(isMuted);
  }, [isMuted]);

  useEffect(() => () => ecgAudio.stop(), []);

  const handlePlayPause = () => {
    ecgAudio.arm();
    ecgAudio.setMuted(isMuted);
    setHasActivated(true);
    onTogglePlay();
  };

  const handleRestart = () => {
    ecgAudio.arm();
    ecgAudio.setMuted(isMuted);
    setHasActivated(true);
    onRestart();
  };

  const handleMute = () => {
    ecgAudio.arm();
    ecgAudio.setMuted(!isMuted);
    onToggleMute();
  };

  return (
    <section
      id="reanimation-monitor"
      className="border border-ink bg-specimen"
      data-tour="tour-reanimate"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-ink px-6 py-4 md:px-8">
        <div>
          <h2 className="font-serif text-2xl">Reanimation Monitor</h2>
          <p className="mt-1 text-base text-ink-muted">
            Replay the incident as a live ECG. Green is healthy, amber is
            overload, crimson is a crash.
          </p>
        </div>
        {onToggleCompare && revivedVitals.length > 0 ? (
          <button
            type="button"
            aria-pressed={compareMode}
            onClick={onToggleCompare}
            className={`border px-4 py-2 text-sm font-semibold uppercase tracking-[0.1em] ${
              compareMode
                ? "border-brass bg-brass text-parchment"
                : "border-ink bg-parchment text-ink hover:bg-ink hover:text-parchment"
            }`}
          >
            BEFORE vs AFTER
          </button>
        ) : null}
      </div>

      <div className="grid min-w-0 gap-6 p-6 md:p-8 lg:grid-cols-[240px_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col items-center justify-center gap-5">
          <div
            aria-hidden="true"
            className={`pointer-events-none relative h-28 w-40 border-2 bg-ink transition-all ${
              isPlaying
                ? "border-brass galvanic-live-glow"
                : cueActive
                  ? "galvani-cue border-brass"
                  : "border-brass/70"
            }`}
          >
            <span className="absolute inset-1 border border-brass/30" />
            <span className="absolute left-3 top-2 text-sm font-semibold uppercase tracking-[0.1em] text-parchment">
              Galvanic
            </span>
            <span className="absolute right-3 top-2 text-sm font-semibold uppercase tracking-[0.1em] text-parchment">
              NO. 07
            </span>
            <span className="absolute left-3 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full border border-parchment bg-brass" />
            <span className="absolute right-3 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full border border-parchment bg-brass" />
            {arcFlash ? (
              <span className="galvanic-arc absolute left-3 right-3 top-1/2 h-[2px] -translate-y-1/2 bg-[#FBBF24] shadow-[0_0_12px_#FBBF24]" />
            ) : null}
            <span
              className={`galvanic-lever absolute left-1/2 top-10 h-8 w-3 origin-bottom -translate-x-1/2 border border-ink bg-brass shadow-[2px_0_0_rgba(244,241,234,0.35)] ${
                isPlaying ? "rotate-[32deg]" : "-rotate-[32deg]"
              }`}
            >
              <span className="absolute -left-1 -top-2 h-4 w-5 border border-ink bg-parchment" />
            </span>
            <span className="absolute bottom-2 left-0 right-0 text-center text-sm font-semibold uppercase tracking-[0.12em] text-parchment">
              {isPlaying ? "Live" : "Paused"}
            </span>
          </div>

          <button
            type="button"
            onClick={handlePlayPause}
            disabled={!hasSession}
            className="w-full border-2 border-ink bg-brass px-4 py-4 text-base font-bold uppercase tracking-[0.08em] text-parchment transition-colors hover:bg-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isPlaying ? "❚❚ PAUSE" : "⚡ REANIMATE (PLAY)"}
          </button>

          <div className="grid w-full grid-cols-2 gap-3">
            <button
              type="button"
              onClick={handleRestart}
              disabled={!hasSession}
              className="flex items-center justify-center gap-2 border border-ink bg-parchment px-3 py-3 text-sm font-semibold uppercase tracking-[0.1em] hover:bg-ink hover:text-parchment disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RotateCcw size={16} /> Restart
            </button>
            <button
              type="button"
              onClick={handleMute}
              className="flex items-center justify-center gap-2 border border-ink bg-parchment px-3 py-3 text-sm font-semibold uppercase tracking-[0.1em] hover:bg-ink hover:text-parchment"
            >
              {isMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
              {isMuted ? "Muted" : "Audio On"}
            </button>
          </div>
        </div>

        <div className="min-w-0 overflow-hidden">
          <div
            id="reanimation-crt"
            ref={containerRef}
            className="relative h-[180px] w-full min-w-0 max-w-full overflow-hidden border-2 border-ink bg-crt"
          >
            <canvas
              ref={canvasRef}
              className="block h-full w-full max-w-full"
            />
            <div className="pointer-events-none absolute inset-0 shadow-[inset_0_0_50px_rgba(0,0,0,0.8)]" />
          </div>

          <div className="mt-4 flex w-full min-w-0 items-center gap-4 overflow-hidden">
            <span className="shrink-0 text-sm text-ink-muted">
              {formatTime(playheadSec)}
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(0.1, durationSec)}
              step={0.01}
              value={Math.min(playheadSec, durationSec)}
              disabled={!hasSession}
              onChange={(event) => onSeek(Number(event.target.value))}
              aria-label="ECG timeline scrubber"
              className="h-2 w-full min-w-0 flex-1 cursor-pointer disabled:cursor-not-allowed"
            />
            <span className="shrink-0 text-sm text-ink-muted">
              {formatTime(durationSec)}
            </span>
          </div>

          <div className="mt-3">
            <SutureTicker session={session} currentSec={playheadSec} />
          </div>
        </div>
      </div>
    </section>
  );
}