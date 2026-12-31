import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SAVE,
  REWARD_IDS,
  parseSaveData,
  playables,
  serializeSaveData,
} from "../game/playables";
import { getStrings, resolveLocale } from "../game/i18n";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => [...store.keys()][i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
}

function mockYtGame(overrides: Partial<Record<string, unknown>> = {}) {
  const sdk = {
    IN_PLAYABLES_ENV: true,
    SDK_VERSION: "1.0.0",
    game: {
      firstFrameReady: vi.fn<() => void>(),
      gameReady: vi.fn<() => void>(),
      loadData: vi.fn<() => Promise<string>>(async () =>
        JSON.stringify({ bestScore: 320, highestLevel: 3, difficulty: "hard", totalPellets: 120 }),
      ),
      saveData: vi.fn<(data: string) => Promise<void>>(async () => {}),
    },
    system: {
      isAudioEnabled: vi.fn<() => boolean>(() => true),
      onAudioEnabledChange: vi.fn<(cb: (e: boolean) => void) => () => void>(() => vi.fn()),
      onPause: vi.fn<(cb: () => void) => () => void>(() => vi.fn()),
      onResume: vi.fn<(cb: () => void) => () => void>(() => vi.fn()),
      getLanguage: vi.fn<() => Promise<string>>(async () => "es-419"),
    },
    engagement: {
      sendScore: vi.fn<(score: { value: number }) => Promise<void>>(async () => {}),
      openYTContent: vi.fn<(content: { id: string; contentType?: number }) => Promise<void>>(
        async () => {},
      ),
      ContentType: { VIDEO: 0, PLAYABLE: 1 },
    },
    ads: {
      requestInterstitialAd: vi.fn<() => Promise<void>>(async () => {}),
      requestRewardedAd: vi.fn<(id: string) => Promise<boolean>>(async () => true),
    },
    health: {
      logError: vi.fn<() => void>(),
      logWarning: vi.fn<() => void>(),
    },
    ...overrides,
  };
  (globalThis as unknown as { ytgame: typeof sdk }).ytgame = sdk;
  return sdk;
}

describe("YouTube Playables Bridge", () => {
  let memoryStorage: Storage;

  beforeEach(() => {
    playables._resetForTests();
    memoryStorage = createMemoryStorage();
    Object.defineProperty(window, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    delete (globalThis as unknown as { ytgame?: unknown }).ytgame;
    vi.restoreAllMocks();
  });

  it("ensures firstFrameReady runs strictly once and before gameReady", () => {
    const sdk = mockYtGame();
    playables.gameReady();
    playables.gameReady();
    playables.firstFrameReady();

    expect(sdk.game.firstFrameReady).toHaveBeenCalledTimes(1);
    expect(sdk.game.gameReady).toHaveBeenCalledTimes(1);
    const firstCall = sdk.game.firstFrameReady.mock.invocationCallOrder[0]!;
    const readyCall = sdk.game.gameReady.mock.invocationCallOrder[0]!;
    expect(firstCall).toBeLessThan(readyCall);
  });

  it("awaits loadData before calling saveData and avoids localStorage in Playables env", async () => {
    const sdk = mockYtGame();
    const setItemSpy = vi.spyOn(memoryStorage, "setItem");

    // Attempt to save before loadData finishes — must queue instead of calling ytgame.game.saveData early
    await playables.saveData({ ...DEFAULT_SAVE, bestScore: 500 });
    expect(sdk.game.saveData).not.toHaveBeenCalled();

    const loaded = await playables.loadData();
    expect(loaded.bestScore).toBe(500);
    expect(loaded.highestLevel).toBe(3);
    expect(loaded.difficulty).toBe("normal");
    expect(loaded.totalPellets).toBe(120);

    // Queued save flushes automatically after loadData completes without clobbering higher fields
    await Promise.resolve();
    expect(sdk.game.saveData).toHaveBeenCalledTimes(1);
    const savedArg = sdk.game.saveData.mock.calls[0]?.[0];
    expect(savedArg).toBeDefined();
    const payload = JSON.parse(savedArg ?? "{}") as Record<string, unknown>;
    expect(payload["bestScore"]).toBe(500);
    expect(payload["highestLevel"]).toBe(3);
    expect(payload["totalPellets"]).toBe(120);
    expect(payload).not.toHaveProperty("language");
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("sends only increasing integer scores to YouTube", async () => {
    const sdk = mockYtGame();
    await playables.sendScore(150.7);
    await playables.sendScore(100);
    await playables.sendScore(150);
    await playables.sendScore(420);

    expect(sdk.engagement.sendScore).toHaveBeenCalledTimes(2);
    expect(sdk.engagement.sendScore).toHaveBeenNthCalledWith(1, { value: 150 });
    expect(sdk.engagement.sendScore).toHaveBeenNthCalledWith(2, { value: 420 });
  });

  it("handles interstitial and rewarded ads with static reward IDs and audio suspension", async () => {
    const sdk = mockYtGame();
    const states: boolean[] = [];
    playables.onAudioEnabledChange((en) => states.push(en));

    const interOk = await playables.requestInterstitialAd();
    expect(interOk).toBe(true);
    expect(sdk.ads.requestInterstitialAd).toHaveBeenCalledTimes(1);

    const rewardEarned = await playables.requestRewardedAd(REWARD_IDS.EXTRA_LIFE);
    expect(rewardEarned).toBe(true);
    expect(sdk.ads.requestRewardedAd).toHaveBeenCalledWith("extra-life-continue");
    expect(states).toEqual([false, true, false, true]);
  });

  it("falls back cleanly when ads reject or throw undefined", async () => {
    mockYtGame({
      ads: {
        requestInterstitialAd: vi.fn<() => Promise<void>>(async () => {
          throw undefined;
        }),
        requestRewardedAd: vi.fn<(id: string) => Promise<boolean>>(async () => {
          throw new Error("no fill");
        }),
      },
    });
    expect(await playables.requestInterstitialAd()).toBe(false);
    expect(await playables.requestRewardedAd(REWARD_IDS.POWER_SURGE)).toBe(false);
  });

  it("fetches language via ytgame.system.getLanguage and resolves locales", async () => {
    mockYtGame();
    const tag = await playables.getLanguage();
    expect(tag).toBe("es-419");
    expect(resolveLocale(tag)).toBe("es");
    expect(getStrings(tag).play).toBe("Jugar");
    expect(resolveLocale("zz-UNKNOWN")).toBe("en");
  });

  it("parses legacy numeric saves and corrupted strings safely", () => {
    expect(parseSaveData("750").bestScore).toBe(750);
    expect(parseSaveData("{broken")).toEqual(DEFAULT_SAVE);
    expect(parseSaveData("")).toEqual(DEFAULT_SAVE);
    expect(serializeSaveData({ ...DEFAULT_SAVE, bestScore: -10 })).toContain('"bestScore":0');
  });

  it("logs errors and warnings safely without throwing", () => {
    const sdk = mockYtGame();
    playables.logError();
    playables.logWarning();
    expect(sdk.health.logError).toHaveBeenCalledTimes(1);
    expect(sdk.health.logWarning).toHaveBeenCalledTimes(1);
  });
});
