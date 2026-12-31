/**
 * Lightweight procedural Web Audio synthesizer.
 * Zero external audio assets (fast load, 100% CSP safe).
 * Strictly respects YouTube Playables audio enabled & pause state.
 */
class ArcadeAudio {
  private ctx: AudioContext | null = null;
  private enabled = true;
  private paused = false;
  private unlocked = false;
  private chompToggle = false;

  private ensureContext(): AudioContext | null {
    if (!this.enabled || this.paused || !this.unlocked) return null;
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return null;
      try {
        this.ctx = new AudioCtor();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /** Call inside a user gesture handler to unlock Web Audio safely. */
  unlock(): void {
    this.unlocked = true;
    if (this.enabled && !this.paused) {
      this.ensureContext();
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!this.ctx) return;
    if (!enabled || this.paused) {
      if (this.ctx.state === "running") {
        void this.ctx.suspend().catch(() => {});
      }
    } else if (this.unlocked && this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!this.ctx) return;
    if (paused || !this.enabled) {
      if (this.ctx.state === "running") {
        void this.ctx.suspend().catch(() => {});
      }
    } else if (this.unlocked && this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
  }

  private tone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType = "triangle",
    gainPeak = 0.08,
    delay = 0,
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(40, freqStart), t0);
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), t0 + duration);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + duration + 0.02);
    } catch {
      // Ignore transient Web Audio scheduling errors
    }
  }

  playPellet(): void {
    this.chompToggle = !this.chompToggle;
    const base = this.chompToggle ? 360 : 470;
    this.tone(base, base * 1.25, 0.065, "triangle", 0.055);
  }

  playPowerOrb(): void {
    this.tone(330, 660, 0.14, "sine", 0.09, 0);
    this.tone(440, 880, 0.18, "triangle", 0.075, 0.08);
    this.tone(660, 1180, 0.2, "sine", 0.07, 0.16);
  }

  playGhostEat(): void {
    this.tone(320, 960, 0.18, "sawtooth", 0.06, 0);
    this.tone(640, 1280, 0.14, "sine", 0.07, 0.09);
  }

  playLoseLife(): void {
    this.tone(480, 260, 0.18, "sawtooth", 0.06, 0);
    this.tone(260, 130, 0.28, "sawtooth", 0.06, 0.14);
  }

  playLevelWin(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      this.tone(n, n * 1.02, 0.16, "triangle", 0.08, idx * 0.11);
    });
  }

  playGameOver(): void {
    const notes = [392, 349.23, 311.13, 261.63];
    notes.forEach((n, idx) => {
      this.tone(n, n * 0.94, 0.22, "sawtooth", 0.055, idx * 0.14);
    });
  }

  playStart(): void {
    this.tone(392, 523.25, 0.1, "triangle", 0.07, 0);
    this.tone(523.25, 783.99, 0.16, "triangle", 0.075, 0.09);
  }

  playClick(): void {
    this.tone(620, 740, 0.04, "sine", 0.04);
  }
}

export const arcadeAudio = new ArcadeAudio();
