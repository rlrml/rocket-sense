import { LruCache } from "../apiCache";
import { PLAYER_ASSET_BASE } from "./playerAssets";

type PlayerWarmupModule = {
  resolvePlayerAssetUrl?: (path: string, assetBase?: string | null) => string;
  setPlayerAssetBase?: (assetBase: string | null) => void;
};

type PreviewAsset = {
  path: string;
  as: "fetch" | "image" | "script";
};

type IdleWindow = Window &
  typeof globalThis & {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };

export type PreviewPlayerWarmupStatus =
  | "idle"
  | "scheduled"
  | "warming-runtime"
  | "runtime-ready"
  | "warming-player"
  | "ready"
  | "error";

const PREVIEW_PLAYER_ASSETS: PreviewAsset[] = [
  { path: "models/stadium/stadium.glb", as: "fetch" },
  { path: "models/ball/scene.gltf", as: "fetch" },
  { path: "models/ball/scene.bin", as: "fetch" },
  { path: "models/ball/textures/Mat.3_baseColor.png", as: "image" },
  { path: "models/wheels/Wheel_Boog.glb", as: "fetch" },
  { path: "draco/draco_decoder.js", as: "script" },
  { path: "draco/draco_wasm_wrapper.js", as: "script" },
  { path: "draco/draco_decoder.wasm", as: "fetch" },
];

const MAX_WARMED_REPLAYS = 6;
const replayWarmupCache = new LruCache<string, Promise<void>>(MAX_WARMED_REPLAYS);
const prefetchedUrls = new Set<string>();
const statusListeners = new Set<(status: PreviewPlayerWarmupStatus) => void>();
let warmupStatus: PreviewPlayerWarmupStatus = "idle";
let runtimeWarmup: Promise<void> | null = null;

/**
 * Schedule lightweight idle preloading only when the user is actually on a
 * replay route. Non-replay routes avoid pulling Three.js / WASM / 3D assets
 * into memory, and we intentionally do not create/destroy an offscreen WebGL
 * context (destroying it discards compiled shaders anyway).
 */
export function schedulePreviewPlayerWarmup(replayId: string | null): () => void {
  if (!replayId) {
    return () => {};
  }
  if (warmupStatus === "idle" || warmupStatus === "error") {
    setWarmupStatus("scheduled");
  }
  return scheduleIdleTask(() => {
    void warmPreviewPlayerForReplay(replayId).catch((error: unknown) => {
      console.debug("Preview player warmup failed:", error);
    });
  });
}

export async function warmPreviewPlayerForReplay(replayId: string): Promise<void> {
  await warmPreviewPlayerRuntime();
  await warmPreviewReplay(replayId);
}

export function getPreviewPlayerWarmupStatus(): PreviewPlayerWarmupStatus {
  return warmupStatus;
}

export function subscribePreviewPlayerWarmupStatus(
  listener: (status: PreviewPlayerWarmupStatus) => void,
): () => void {
  statusListeners.add(listener);
  listener(warmupStatus);
  return () => {
    statusListeners.delete(listener);
  };
}

async function warmPreviewPlayerRuntime(): Promise<void> {
  if (!runtimeWarmup) {
    setWarmupStatus("warming-runtime");
    runtimeWarmup = (async () => {
      const [, playerModule] = await Promise.all([
        import("./EventClipPlayer"),
        import("@rlrml/player") as unknown as Promise<PlayerWarmupModule>,
      ]);

      playerModule.setPlayerAssetBase?.(PLAYER_ASSET_BASE);
      prefetchPreviewPlayerAssets(playerModule);
      setWarmupStatus("runtime-ready");
    })();
    runtimeWarmup.catch(() => {
      runtimeWarmup = null;
      setWarmupStatus("error");
    });
  }
  return runtimeWarmup;
}

async function warmPreviewReplay(replayId: string): Promise<void> {
  const existing = replayWarmupCache.get(replayId);
  if (existing) {
    return existing;
  }
  const pending = (async () => {
    setWarmupStatus("warming-player");
    const { preloadReplay } = await import("./replayModel");
    await preloadReplay(replayId);
    setWarmupStatus("ready");
  })();
  replayWarmupCache.set(replayId, pending);
  pending.catch(() => {
    if (replayWarmupCache.get(replayId) === pending) {
      replayWarmupCache.delete(replayId);
    }
  });
  return pending;
}

function prefetchPreviewPlayerAssets(playerModule: PlayerWarmupModule): void {
  if (typeof document === "undefined") {
    return;
  }
  for (const asset of PREVIEW_PLAYER_ASSETS) {
    prefetchAsset(resolveAssetUrl(asset.path, playerModule), asset.as);
  }
}

function resolveAssetUrl(path: string, playerModule: PlayerWarmupModule): string {
  const resolved = playerModule.resolvePlayerAssetUrl?.(path, PLAYER_ASSET_BASE);
  if (resolved) {
    return resolved;
  }
  return new URL(path.replace(/^\/+/, ""), new URL(PLAYER_ASSET_BASE, window.location.href)).href;
}

function prefetchAsset(href: string, as: PreviewAsset["as"]): void {
  if (prefetchedUrls.has(href)) {
    return;
  }
  prefetchedUrls.add(href);

  const link = document.createElement("link");
  link.rel = "prefetch";
  link.href = href;
  link.as = as;
  (link as HTMLLinkElement & { fetchPriority?: "low" }).fetchPriority = "low";
  document.head.appendChild(link);
}

function setWarmupStatus(status: PreviewPlayerWarmupStatus): void {
  if (warmupStatus === status) {
    return;
  }
  warmupStatus = status;
  for (const listener of statusListeners) {
    listener(status);
  }
}

function scheduleIdleTask(task: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  let cancelled = false;
  const run = () => {
    if (!cancelled) {
      task();
    }
  };

  const idleWindow = window as IdleWindow;
  if (
    typeof idleWindow.requestIdleCallback === "function" &&
    typeof idleWindow.cancelIdleCallback === "function"
  ) {
    const handle = idleWindow.requestIdleCallback(run, { timeout: 5000 });
    return () => {
      cancelled = true;
      idleWindow.cancelIdleCallback(handle);
    };
  }

  const handle = window.setTimeout(run, 1500);
  return () => {
    cancelled = true;
    window.clearTimeout(handle);
  };
}
