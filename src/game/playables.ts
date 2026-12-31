export type Difficulty = "easy" | "normal" | "hard";

export interface SaveData {
  version: 1;
  bestScore: number;
  highestLevel: number;
  difficulty: Difficulty;
  totalPellets: number;
}

export const DEFAULT_SAVE: SaveData = {
  version: 1,
  bestScore: 0,
  highestLevel: 1,
  difficulty: "normal",
  totalPellets: 0,
};

/**
 * Static, readable, non-PII reward IDs reused identically each time
 * the corresponding rewarded ad placement is offered.
 */
export const REWARD_IDS = {
  EXTRA_LIFE: "extra-life-continue",
  POWER_SURGE: "power-surge-bonus",
} as const;

export type RewardId = (typeof REWARD_IDS)[keyof typeof REWARD_IDS];

const LOCAL_SAVE_KEY = "chomp3d-save-v1";
const LEGACY_BEST_KEY = "chomp-best";
const MAX_SAVE_BYTES = 3 * 1024 * 1024; // 3 MiB hard limit per Playables SDK
const MAX_SAFE_SCORE = Number.MAX_SAFE_INTEGER;
const LOAD_TIMEOUT_MS = 4000;

function hasSdk(): boolean {
  return typeof ytgame !== "undefined";
}

function isDifficulty(val: unknown): val is Difficulty {
  return val === "easy" || val === "normal" || val === "hard";
}

function toSafeNonNegInt(val: unknown, fallback = 0): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.max(0, Math.min(MAX_SAFE_SCORE, Math.floor(val)));
}

function isWellFormedUtf16(str: string): boolean {
  const maybeFn = (str as string & { isWellFormed?: () => boolean }).isWellFormed;
  if (typeof maybeFn === "function") {
    return maybeFn.call(str);
  }
  // Fallback lone-surrogate check for older runtimes
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      } else {
        return false;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function utf8ByteLength(str: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str).byteLength;
  }
  return str.length * 2;
}

export function parseSaveData(raw: string | null | undefined): SaveData {
  if (!raw || typeof raw !== "string") return { ...DEFAULT_SAVE };
  const trimmed = raw.trim();
  if (!trimmed) return { ...DEFAULT_SAVE };

  // Support legacy numeric-only save strings gracefully
  if (/^\d+$/.test(trimmed)) {
    return {
      ...DEFAULT_SAVE,
      bestScore: toSafeNonNegInt(Number(trimmed), 0),
    };
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === "number") {
      return { ...DEFAULT_SAVE, bestScore: toSafeNonNegInt(parsed, 0) };
    }
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_SAVE };
    }
    const rec = parsed as Record<string, unknown>;
    return {
      version: 1,
      bestScore: toSafeNonNegInt(rec["bestScore"] ?? rec["best"], 0),
      highestLevel: Math.max(1, toSafeNonNegInt(rec["highestLevel"] ?? rec["level"], 1)),
      difficulty: isDifficulty(rec["difficulty"]) ? rec["difficulty"] : "normal",
      totalPellets: toSafeNonNegInt(rec["totalPellets"], 0),
    };
  } catch {
    return { ...DEFAULT_SAVE };
  }
}

export function serializeSaveData(data: SaveData): string {
  // Never store user language preference inside cloud save data
  const clean: SaveData = {
    version: 1,
    bestScore: toSafeNonNegInt(data.bestScore, 0),
    highestLevel: Math.max(1, toSafeNonNegInt(data.highestLevel, 1)),
    difficulty: isDifficulty(data.difficulty) ? data.difficulty : "normal",
    totalPellets: toSafeNonNegInt(data.totalPellets, 0),
  };
  return JSON.stringify(clean);
}

class PlayablesBridge {
  private firstFrameCalled = false;
  private gameReadyCalled = false;
  private loadCompleted = false;
  private loadPromise: Promise<SaveData> | null = null;
  private pendingSave: SaveData | null = null;
  private saveInFlight = false;
  private lastSentScore = 0;
  private errorListenersInstalled = false;
  private audioSubscribers = new Set<(enabled: boolean) => void>();
  private adAudioSuspended = false;

  isSdkLoaded(): boolean {
    return hasSdk();
  }

  isInPlayablesEnv(): boolean {
    return hasSdk() && Boolean(ytgame.IN_PLAYABLES_ENV);
  }

  getSdkVersion(): string | null {
    if (!hasSdk()) return null;
    try {
      return typeof ytgame.SDK_VERSION === "string" ? ytgame.SDK_VERSION : null;
    } catch {
      return null;
    }
  }

  /**
   * Call as soon as the first frame (loading/splash or game frame) paints.
   * Guaranteed to fire at most once and always before gameReady().
   */
  firstFrameReady(): void {
    if (this.firstFrameCalled) return;
    this.firstFrameCalled = true;
    if (!hasSdk()) return;
    try {
      ytgame.game.firstFrameReady();
    } catch {
      this.logWarning();
    }
  }

  /**
   * Call only when loading is complete and the player can immediately interact.
   * Ensures firstFrameReady() has already been signaled.
   */
  gameReady(): void {
    if (this.gameReadyCalled) return;
    if (!this.firstFrameCalled) {
      this.firstFrameReady();
    }
    this.gameReadyCalled = true;
    if (!hasSdk()) return;
    try {
      ytgame.game.gameReady();
    } catch {
      this.logWarning();
    }
  }

  /**
   * Loads player progress.
   * Inside YouTube Playables, strictly uses ytgame.game.loadData().
   * Outside Playables, falls back to localStorage.
   */
  loadData(): Promise<SaveData> {
    if (this.loadPromise) return this.loadPromise;

    this.loadPromise = (async () => {
      let data: SaveData = { ...DEFAULT_SAVE };
      try {
        if (this.isInPlayablesEnv()) {
          const raw = await Promise.race<string>([
            ytgame.game.loadData(),
            new Promise<string>((_, reject) =>
              window.setTimeout(() => reject(new Error("loadData timeout")), LOAD_TIMEOUT_MS),
            ),
          ]);
          data = parseSaveData(raw);
          this.loadCompleted = true;
        } else if (hasSdk()) {
          // SDK present in local/test mode: still invoke loadData() so SDK monitors see it
          try {
            const raw = await ytgame.game.loadData();
            if (raw && raw.trim().length > 0) {
              data = parseSaveData(raw);
            } else {
              data = this.readLocalFallback();
            }
          } catch {
            data = this.readLocalFallback();
          }
          this.loadCompleted = true;
        } else {
          data = this.readLocalFallback();
          this.loadCompleted = true;
        }
      } catch {
        this.logWarning();
        // If Playables loadData failed, keep loadCompleted false so we don't blindly overwrite
        // cloud progress, unless not in Playables env.
        if (!this.isInPlayablesEnv()) {
          data = this.readLocalFallback();
          this.loadCompleted = true;
        }
      }

      if (data.bestScore > this.lastSentScore) {
        this.lastSentScore = data.bestScore;
      }

      if (this.loadCompleted && this.pendingSave) {
        const queued = this.pendingSave;
        this.pendingSave = null;
        // Merge monotonically so a pre-load save can never overwrite higher cloud progress
        const merged: SaveData = {
          version: 1,
          bestScore: Math.max(data.bestScore, queued.bestScore),
          highestLevel: Math.max(data.highestLevel, queued.highestLevel),
          difficulty: queued.difficulty,
          totalPellets: Math.max(data.totalPellets, queued.totalPellets),
        };
        data = merged;
        void this.saveData(merged);
      }

      return data;
    })();

    return this.loadPromise;
  }

  private readLocalFallback(): SaveData {
    try {
      const saved = window.localStorage.getItem(LOCAL_SAVE_KEY);
      if (saved) return parseSaveData(saved);
      const legacy = window.localStorage.getItem(LEGACY_BEST_KEY);
      if (legacy) return parseSaveData(legacy);
    } catch {
      // Ignore storage access errors in restricted contexts
    }
    return { ...DEFAULT_SAVE };
  }

  /**
   * Saves player progress.
   * Never calls ytgame.game.saveData() before loadData() has successfully completed.
   * Coalesces rapid updates to avoid excessive API calls.
   */
  async saveData(data: SaveData): Promise<void> {
    if (!this.loadCompleted) {
      this.pendingSave = data;
      return;
    }

    const serialized = serializeSaveData(data);
    if (!isWellFormedUtf16(serialized)) {
      this.logWarning();
      return;
    }
    if (utf8ByteLength(serialized) > MAX_SAVE_BYTES) {
      this.logWarning();
      return;
    }

    if (this.saveInFlight) {
      this.pendingSave = data;
      return;
    }

    this.saveInFlight = true;
    try {
      if (this.isInPlayablesEnv()) {
        await ytgame.game.saveData(serialized);
      } else {
        try {
          window.localStorage.setItem(LOCAL_SAVE_KEY, serialized);
        } catch {
          // Ignore storage quota / privacy mode errors
        }
        if (hasSdk()) {
          // No-op locally or recorded by Playables Test Suite
          await ytgame.game.saveData(serialized);
        }
      }
    } catch {
      this.logWarning();
    } finally {
      this.saveInFlight = false;
      if (this.pendingSave) {
        const next = this.pendingSave;
        this.pendingSave = null;
        void this.saveData(next);
      }
    }
  }

  /**
   * Sends the player's score to YouTube (highest score dimension).
   * Rejects invalid or non-increasing values to stay aligned with in-game Best score.
   */
  async sendScore(score: number): Promise<void> {
    const safeScore = toSafeNonNegInt(score, 0);
    if (safeScore <= 0 || safeScore <= this.lastSentScore) return;
    const previous = this.lastSentScore;
    this.lastSentScore = safeScore;
    if (!hasSdk()) return;
    try {
      await ytgame.engagement.sendScore({ value: safeScore });
    } catch {
      if (this.lastSentScore === safeScore) {
        this.lastSentScore = previous;
      }
      this.logWarning();
    }
  }

  /**
   * Retrieves the user's BCP-47 language tag from YouTube settings.
   * Never reads navigator.language inside YouTube Playables.
   */
  async getLanguage(): Promise<string> {
    if (hasSdk()) {
      try {
        const tag = await ytgame.system.getLanguage();
        if (typeof tag === "string" && tag.trim().length > 0) {
          return tag.trim();
        }
      } catch {
        this.logWarning();
      }
    }
    return "en";
  }

  isAudioEnabled(): boolean {
    if (this.adAudioSuspended) return false;
    if (!hasSdk()) return true;
    try {
      return Boolean(ytgame.system.isAudioEnabled());
    } catch {
      return true;
    }
  }

  onAudioEnabledChange(cb: (enabled: boolean) => void): () => void {
    this.audioSubscribers.add(cb);
    let sdkUnsub: (() => void) | undefined;
    if (hasSdk()) {
      try {
        sdkUnsub = ytgame.system.onAudioEnabledChange((enabled: boolean) => {
          cb(this.adAudioSuspended ? false : Boolean(enabled));
        });
      } catch {
        this.logWarning();
      }
    }
    return () => {
      this.audioSubscribers.delete(cb);
      try {
        sdkUnsub?.();
      } catch {
        // Ignore teardown errors
      }
    };
  }

  private notifyAudioSubscribers(enabled: boolean): void {
    this.audioSubscribers.forEach((fn) => fn(enabled));
  }

  onPause(cb: () => void): () => void {
    if (!hasSdk()) return () => {};
    try {
      return ytgame.system.onPause(() => {
        cb();
      });
    } catch {
      this.logWarning();
      return () => {};
    }
  }

  onResume(cb: () => void): () => void {
    if (!hasSdk()) return () => {};
    try {
      return ytgame.system.onResume(() => {
        cb();
      });
    } catch {
      this.logWarning();
      return () => {};
    }
  }

  /**
   * Requests an interstitial ad at natural breakpoints (e.g., level clear / game over).
   * Always handles failures gracefully and never rewards players for interstitials.
   */
  async requestInterstitialAd(): Promise<boolean> {
    if (!hasSdk()) return false;
    const inEnv = this.isInPlayablesEnv();
    if (inEnv) {
      this.adAudioSuspended = true;
      this.notifyAudioSubscribers(false);
    }
    try {
      await ytgame.ads.requestInterstitialAd();
      return true;
    } catch {
      return false;
    } finally {
      if (inEnv) {
        this.adAudioSuspended = false;
        this.notifyAudioSubscribers(this.isAudioEnabled());
      }
    }
  }

  /**
   * Requests an opt-in rewarded ad using a static, non-PII rewardId.
   * Returns true only when the player earned the reward.
   */
  async requestRewardedAd(rewardId: RewardId): Promise<boolean> {
    if (!hasSdk()) return false;
    const inEnv = this.isInPlayablesEnv();
    if (inEnv) {
      this.adAudioSuspended = true;
      this.notifyAudioSubscribers(false);
    }
    try {
      const earned = await ytgame.ads.requestRewardedAd(rewardId);
      return Boolean(earned);
    } catch {
      return false;
    } finally {
      if (inEnv) {
        this.adAudioSuspended = false;
        this.notifyAudioSubscribers(this.isAudioEnabled());
      }
    }
  }

  /**
   * Opens YouTube content via the Playables SDK (no direct external anchor links).
   * Provided for optional future creator promos; not triggered automatically.
   */
  async openYTContent(
    id: string,
    contentType: "VIDEO" | "PLAYABLE" = "VIDEO",
  ): Promise<boolean> {
    if (!hasSdk() || !id.trim()) return false;
    try {
      const resolvedType =
        contentType === "PLAYABLE"
          ? ytgame.engagement.ContentType.PLAYABLE
          : ytgame.engagement.ContentType.VIDEO;
      await ytgame.engagement.openYTContent({ id: id.trim(), contentType: resolvedType });
      return true;
    } catch {
      this.logWarning();
      return false;
    }
  }

  logError(): void {
    if (!hasSdk()) return;
    try {
      ytgame.health.logError();
    } catch {
      // Best-effort health telemetry
    }
  }

  logWarning(): void {
    if (!hasSdk()) return;
    try {
      ytgame.health.logWarning();
    } catch {
      // Best-effort health telemetry
    }
  }

  installGlobalErrorListeners(): void {
    if (this.errorListenersInstalled || typeof window === "undefined") return;
    this.errorListenersInstalled = true;
    window.addEventListener("error", () => {
      this.logError();
    });
    window.addEventListener("unhandledrejection", () => {
      this.logError();
    });
  }

  /** @internal Test helper */
  _resetForTests(): void {
    this.firstFrameCalled = false;
    this.gameReadyCalled = false;
    this.loadCompleted = false;
    this.loadPromise = null;
    this.pendingSave = null;
    this.saveInFlight = false;
    this.lastSentScore = 0;
    this.adAudioSuspended = false;
    this.audioSubscribers.clear();
  }
}

export const playables = new PlayablesBridge();
