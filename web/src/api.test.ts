import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addFavoritePlayer,
  clearAccessToken,
  createMistakeReview,
  deleteReplay,
  getCurrentUser,
  getFavorites,
  getPlayerStatOverview,
  getProcessingVersion,
  getReplay,
  invalidateAllApiCaches,
  listEventTypes,
  listMistakeReviews,
  listReplayEvents,
  listReplayFilterOptions,
  listReplays,
  reprocessReplay,
  setAccessToken,
  setReplayVisibility,
  uploadReplay,
} from "./api";
import { InFlightDeduplicator, LruCache, TtlLruCache } from "./apiCache";
import type { CreateMistakeReviewRequest, ReplayResponse } from "./types";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeReplay(id: string, overrides: Partial<ReplayResponse> = {}): ReplayResponse {
  return {
    id,
    status: "processed",
    visibility: "public",
    ...overrides,
  } as ReplayResponse;
}

describe("LruCache", () => {
  it("evicts the least-recently-used entry and promotes on get/set", () => {
    const cache = new LruCache<string, number>(2);
    cache.set("a", 1);
    cache.set("b", 2);
    // Access "a" so "b" becomes the least-recently-used key.
    expect(cache.get("a")).toBe(1);
    cache.set("c", 3);

    expect(cache.size).toBe(2);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
    expect(cache.get("c")).toBe(3);

    // Updating "a" promotes it ahead of "c".
    cache.set("a", 10);
    cache.set("d", 4);
    expect(cache.get("c")).toBeUndefined();
    expect(cache.get("a")).toBe(10);
    expect(cache.get("d")).toBe(4);
  });

  it("supports deleteWhere and rejects non-positive capacities", () => {
    expect(() => new LruCache<string, number>(0)).toThrow(RangeError);
    expect(() => new LruCache<string, number>(-3)).toThrow(RangeError);

    const cache = new LruCache<string, number>(4);
    cache.set("replay-1@t1::goal", 1);
    cache.set("replay-1@t2::goal", 2);
    cache.set("replay-2@t1::goal", 3);
    cache.deleteWhere((key) => key.startsWith("replay-1@t1"));

    expect(cache.size).toBe(2);
    expect(cache.get("replay-1@t1::goal")).toBeUndefined();
    expect(cache.get("replay-1@t2::goal")).toBe(2);
    expect(cache.get("replay-2@t1::goal")).toBe(3);
  });
});

describe("TtlLruCache", () => {
  it("expires entries once TTL elapses and respects LRU capacity", () => {
    let now = 1000;
    const cache = new TtlLruCache<string, string>(2, () => now);
    cache.set("k1", "v1", 500);
    cache.set("k2", "v2", 1000);

    expect(cache.get("k1")).toBe("v1");
    now = 1500;
    expect(cache.get("k1")).toBeUndefined();
    expect(cache.get("k2")).toBe("v2");

    cache.set("k3", "v3", 1000);
    cache.set("k4", "v4", 1000);
    expect(cache.size).toBe(2);
    expect(cache.get("k2")).toBeUndefined();
    expect(cache.get("k3")).toBe("v3");
    expect(cache.get("k4")).toBe("v4");
  });
});

describe("InFlightDeduplicator", () => {
  it("deduplicates concurrent calls, releases after settle, and bumps generation on invalidate", async () => {
    const dedup = new InFlightDeduplicator();
    let resolveFirst!: (value: string) => void;
    const factory = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const p1 = dedup.run("key", factory);
    const p2 = dedup.run("key", factory);
    expect(p1).toBe(p2);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(dedup.size).toBe(1);

    resolveFirst("ok");
    await expect(p1).resolves.toBe("ok");
    expect(dedup.size).toBe(0);

    const genBefore = dedup.generation;
    dedup.invalidate();
    expect(dedup.generation).toBe(genBefore + 1);
  });

  it("does not retain rejected promises", async () => {
    const dedup = new InFlightDeduplicator();
    let attempt = 0;
    const factory = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("boom");
      return "recovered";
    });

    await expect(dedup.run("k", factory)).rejects.toThrow("boom");
    expect(dedup.size).toBe(0);
    await expect(dedup.run("k", factory)).resolves.toBe("recovered");
    expect(factory).toHaveBeenCalledTimes(2);
  });
});

describe("api in-memory caching, deduplication, and invalidation", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    invalidateAllApiCaches();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    invalidateAllApiCaches();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("caches replays in memory from listReplays without touching sessionStorage", async () => {
    const replay = makeReplay("replay-42");
    fetchMock.mockResolvedValueOnce(jsonResponse({ replays: [replay], count: 1, offset: 0 }));

    await listReplays(new URLSearchParams());
    const fetched = await getReplay("replay-42");

    expect(fetched).toEqual(replay);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // forceRefresh bypasses the in-memory LRU and updates it with fresh data.
    const refreshed = makeReplay("replay-42", { visibility: "private" });
    fetchMock.mockResolvedValueOnce(jsonResponse(refreshed));
    const fresh = await getReplay("replay-42", { forceRefresh: true });
    expect(fresh.visibility).toBe("private");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const cachedAfterRefresh = await getReplay("replay-42");
    expect(cachedAfterRefresh.visibility).toBe("private");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caches and deduplicates replay events and evicts older processedAt versions", async () => {
    let resolveEvents!: (value: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveEvents = resolve;
        }),
    );

    const req1 = listReplayEvents("r1", ["goal"], "2026-01-01T00:00:00Z");
    const req2 = listReplayEvents("r1", ["goal"], "2026-01-01T00:00:00Z");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveEvents(jsonResponse({ events: [{ id: "e1" }], count: 1, offset: 0, next_offset: null }));
    const [res1, res2] = await Promise.all([req1, req2]);
    expect(res1.events).toHaveLength(1);
    expect(res2.events).toHaveLength(1);

    // Subsequent identical read hits LRU cache directly.
    const cached = await listReplayEvents("r1", ["goal"], "2026-01-01T00:00:00Z");
    expect(cached.events).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Newer processedAt fetches fresh events and evicts the older processedAt entry.
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ events: [{ id: "e2" }], count: 1, offset: 0, next_offset: null }),
    );
    const newer = await listReplayEvents("r1", ["goal"], "2026-01-02T00:00:00Z");
    expect(newer.events).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Asking for the older processedAt now misses cache because it was evicted.
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ events: [{ id: "e1-refetched" }], count: 1, offset: 0, next_offset: null }),
    );
    await listReplayEvents("r1", ["goal"], "2026-01-01T00:00:00Z");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("caches slow-changing metadata and career stats with TTL and deduplicates concurrent GETs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T00:00:00Z"));

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ event_types: [{ key: "goal", category: "core" }] }))
      .mockResolvedValueOnce(jsonResponse({ extractor_version: "1" }))
      .mockResolvedValueOnce(jsonResponse({ maps: [], playlists: [], seasons: [] }))
      .mockResolvedValueOnce(jsonResponse({ replay_count: 10 }));

    const [et1, et2] = await Promise.all([listEventTypes(), listEventTypes()]);
    expect(et1).toEqual(et2);
    await getProcessingVersion();
    await getProcessingVersion();
    await listReplayFilterOptions();
    await listReplayFilterOptions();
    await getPlayerStatOverview("steam", "123", new URLSearchParams());
    await getPlayerStatOverview("steam", "123", new URLSearchParams());

    expect(fetchMock).toHaveBeenCalledTimes(4);

    // After 31s, short-TTL career stats expire while 60s filter options & 5m metadata stay warm.
    vi.advanceTimersByTime(31_000);
    fetchMock.mockResolvedValueOnce(jsonResponse({ replay_count: 11 }));
    await getPlayerStatOverview("steam", "123", new URLSearchParams());
    await listReplayFilterOptions();
    await listEventTypes();
    await getProcessingVersion();
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("invalidates all caches on auth changes and prevents stale in-flight writes", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });

    let resolveInFlight!: (value: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveInFlight = resolve;
        }),
    );

    const staleRequest = getPlayerStatOverview("steam", "123", new URLSearchParams());

    // User signs in while the anonymous request is still in flight.
    setAccessToken("new-token");

    // Stale response resolves after auth change — must NOT populate cache.
    resolveInFlight(jsonResponse({ replay_count: 1 }));
    await staleRequest;

    fetchMock.mockResolvedValueOnce(jsonResponse({ replay_count: 99 }));
    const fresh = await getPlayerStatOverview("steam", "123", new URLSearchParams());
    expect((fresh as unknown as { replay_count: number }).replay_count).toBe(99);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Signing out clears all caches including static metadata.
    fetchMock.mockResolvedValueOnce(jsonResponse({ event_types: [] }));
    await listEventTypes();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    clearAccessToken();
    fetchMock.mockResolvedValueOnce(jsonResponse({ event_types: [] }));
    await listEventTypes();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("invalidates affected caches on upload, delete, reprocess, and visibility mutations", async () => {
    const r1 = makeReplay("r1");
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ replays: [r1], count: 1, offset: 0 }))
      .mockResolvedValueOnce(jsonResponse({ maps: [], playlists: [], seasons: [] }))
      .mockResolvedValueOnce(jsonResponse({ event_types: [{ key: "goal", category: "core" }] }))
      .mockResolvedValueOnce(
        jsonResponse({ events: [{ id: "e1" }], count: 1, offset: 0, next_offset: null }),
      );

    await listReplays(new URLSearchParams());
    await listReplayFilterOptions();
    await listEventTypes();
    await listReplayEvents("r1", ["goal"]);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // Reprocessing r1 evicts r1 from replay & event caches and clears filter options,
    // while keeping static metadata (event types) cached.
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: "queued" }));
    await reprocessReplay("r1");

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ maps: ["dfh"], playlists: [], seasons: [] }))
      .mockResolvedValueOnce(
        jsonResponse({ events: [{ id: "e2" }], count: 1, offset: 0, next_offset: null }),
      );
    await listEventTypes(); // still cached!
    await listReplayFilterOptions(); // refetched
    await listReplayEvents("r1", ["goal"]); // refetched
    expect(fetchMock).toHaveBeenCalledTimes(7);

    // Visibility update updates replayCache and clears data caches.
    const privateR1 = makeReplay("r1", { visibility: "private" });
    fetchMock.mockResolvedValueOnce(jsonResponse(privateR1));
    await setReplayVisibility("r1", "private");
    const cachedAfterVis = await getReplay("r1");
    expect(cachedAfterVis.visibility).toBe("private");

    // Delete evicts r1 from replayCache and clears data caches.
    fetchMock.mockResolvedValueOnce(jsonResponse(null, 204));
    await deleteReplay("r1");
    fetchMock.mockResolvedValueOnce(jsonResponse(makeReplay("r1")));
    await getReplay("r1");

    // Upload caches uploaded replay and clears data caches.
    const uploaded = makeReplay("r2");
    fetchMock.mockResolvedValueOnce(jsonResponse({ replay: uploaded }));
    const file = new File(["bytes"], "match.replay");
    await uploadReplay(file);
    const cachedUploaded = await getReplay("r2");
    expect(cachedUploaded.id).toBe("r2");
  });

  it("does not join a GET that was already in flight when a mutation completed", async () => {
    let resolveStale: (response: Response) => void = () => {};
    fetchMock.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        resolveStale = resolve;
      }),
    );
    const stale = listMistakeReviews("r1");

    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "review-1" }));
    await createMistakeReview("r1", {} as CreateMistakeReviewRequest);

    fetchMock.mockResolvedValueOnce(jsonResponse({ reviews: [{ id: "review-1" }] }));
    const fresh = await listMistakeReviews("r1");
    expect(fresh).toEqual({ reviews: [{ id: "review-1" }] });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    resolveStale(jsonResponse({ reviews: [] }));
    await expect(stale).resolves.toEqual({ reviews: [] });
  });

  it("canonicalizes query parameter order for cached reads and caches current user / favorites", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ replay_count: 5 }));
    const p1 = new URLSearchParams([
      ["team-size", "3v3"],
      ["game-type", "ranked"],
    ]);
    const p2 = new URLSearchParams([
      ["game-type", "ranked"],
      ["team-size", "3v3"],
    ]);
    await getPlayerStatOverview("steam", "123", p1);
    await getPlayerStatOverview("steam", "123", p2);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "u1", display_name: "Test" }));
    await getCurrentUser();
    await getCurrentUser();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockResolvedValueOnce(jsonResponse({ players: [], uploaders: [] }));
    await getFavorites();
    await getFavorites();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fetchMock.mockResolvedValueOnce(jsonResponse(null, 204));
    await addFavoritePlayer("steam", "123");
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        players: [{ platform: "steam", platform_player_id: "123" }],
        uploaders: [],
      }),
    );
    const updated = await getFavorites();
    expect(updated.players).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});
