/**
 * GALVANI ECG audio synthesizer.
 *
 * Pure WebAudio: a short medical-monitor beep scheduled from the current BPM
 * and a low continuous tone during flatline buckets. No audio asset files.
 * The AudioContext is created/resumed only from a user gesture (knife switch).
 */
import type { VitalBucket } from "@/types/engine";

type AudioContextConstructor = typeof AudioContext;

class EcgAudioEngine {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private flatlineOsc: OscillatorNode | null = null;
  private flatlineGain: GainNode | null = null;
  private muted = false;
  private nextBeatAt = 0;

  /** Must be called from a click/keydown gesture to satisfy autoplay policy. */
  arm(): void {
    if (typeof window === "undefined") return;

    if (!this.context) {
      const AudioCtor: AudioContextConstructor | undefined =
        window.AudioContext ??
        (
          window as unknown as {
            webkitAudioContext?: AudioContextConstructor;
          }
        ).webkitAudioContext;
      if (!AudioCtor) return;

      this.context = new AudioCtor();
      this.master = this.context.createGain();
      this.master.gain.value = this.muted ? 0 : 0.8;
      this.master.connect(this.context.destination);
    }

    if (this.context.state === "suspended") {
      void this.context.resume();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.context && this.master) {
      this.master.gain.setTargetAtTime(
        muted ? 0 : 0.8,
        this.context.currentTime,
        0.01,
      );
    }
  }

  /** Call once per animation frame with the bucket under the playhead. */
  tick(bucket: VitalBucket | undefined, playing: boolean): void {
    const context = this.context;
    const master = this.master;
    if (!context || !master) return;

    if (!playing || !bucket || bucket.bpm <= 0) {
      this.stopFlatline();
      if (!playing) this.nextBeatAt = 0;
      return;
    }

    if (bucket.status === "flatline") {
      this.startFlatline();
      this.nextBeatAt = 0;
      return;
    }

    this.stopFlatline();

    const now = context.currentTime;
    const bpm = Math.min(220, Math.max(30, bucket.bpm));
    const interval = 60 / bpm;

    if (this.nextBeatAt < now - 0.5) this.nextBeatAt = now;
    while (this.nextBeatAt < now + 0.12) {
      this.scheduleBeep(this.nextBeatAt, bucket.status);
      this.nextBeatAt += interval;
    }
  }

  stop(): void {
    this.stopFlatline();
    this.nextBeatAt = 0;
  }

  private scheduleBeep(
    at: number,
    status: VitalBucket["status"],
  ): void {
    const context = this.context;
    const master = this.master;
    if (!context || !master) return;

    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const peak = status === "tachycardia" ? 0.12 : 0.09;

    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(
      status === "tachycardia" ? 1040 : 880,
      at,
    );
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.09);

    oscillator.connect(gain);
    gain.connect(master);
    oscillator.start(at);
    oscillator.stop(at + 0.1);
    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
    };
  }

  private startFlatline(): void {
    const context = this.context;
    const master = this.master;
    if (!context || !master || this.flatlineOsc) return;

    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 150;
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.setTargetAtTime(0.06, context.currentTime, 0.05);

    oscillator.connect(gain);
    gain.connect(master);
    oscillator.start();

    this.flatlineOsc = oscillator;
    this.flatlineGain = gain;
  }

  private stopFlatline(): void {
    const context = this.context;
    if (!context) return;

    const oscillator = this.flatlineOsc;
    const gain = this.flatlineGain;
    this.flatlineOsc = null;
    this.flatlineGain = null;

    if (gain) {
      gain.gain.setTargetAtTime(0.0001, context.currentTime, 0.03);
    }
    if (oscillator) {
      try {
        oscillator.stop(context.currentTime + 0.15);
      } catch {
        // Already stopped.
      }
      oscillator.onended = () => {
        oscillator.disconnect();
        gain?.disconnect();
      };
    }
  }
}

export const ecgAudio = new EcgAudioEngine();