import type { RawReplayFramesData, ReplayLoadResult, ReplayModel } from "@rlrml/player";
import { LruCache } from "../apiCache";

export type LocalReprocessProgressStage =
  | "initializing"
  | "downloading"
  | "processing"
  | "encoding"
  | "uploading";

export interface LocalReprocessProgress {
  stage: LocalReprocessProgressStage;
  message: string;
  progress: number | null;
  loadedBytes?: number;
  totalBytes?: number;
}

type LocalReprocessWorkerMessage =
  | {
      type: "progress";
      requestId: number;
      stage: Exclude<LocalReprocessProgressStage, "uploading">;
      message: string;
      progress: number | null;
      loadedBytes?: number;
      totalBytes?: number;
    }
  | { type: "complete"; requestId: number; scaffoldJson: string }
  | { type: "error"; requestId: number; message: string };

type ParseWorkerResponse =
  | { id: number; ok: true; rawBuffer: ArrayBuffer }
  | { id: number; ok: false; message: string };

const MAX_CACHED_REPLAYS = 6;

// Parsing a replay is expensive, so keep a bounded LRU cache of decoded models.
// Every consumer in the app (the event clip player, kickoff/goal diagrams)
// shares this cache so switching views on the active replay is instant without
// leaking tens of MB per replay across a long browsing session.
//
// `@rlrml/player` is imported lazily here so 2D/metadata consumers that import
// this module do not pull Three.js into their initial chunks.
const replayLoadCache = new LruCache<string, Promise<ReplayLoadResult>>(MAX_CACHED_REPLAYS);

const textDecoder = new TextDecoder();

let parseWorker: Worker | null = null;
let nextParseRequestId = 1;
const pendingParseRequests = new Map<
  number,
  { resolve: (buffer: ArrayBuffer) => void; reject: (error: Error) => void }
>();

function getParseWorker(): Worker {
  if (!parseWorker) {
    const worker = new Worker(new URL("./replayParse.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<ParseWorkerResponse>) => {
      const response = event.data;
      const pending = pendingParseRequests.get(response.id);
      if (!pending) return;
      pendingParseRequests.delete(response.id);
      if (response.ok) {
        pending.resolve(response.rawBuffer);
      } else {
        pending.reject(new Error(response.message));
      }
    };
    worker.onerror = (event) => {
      if (parseWorker === worker) {
        parseWorker = null;
      }
      worker.terminate();
      const error = new Error(event.message || "Replay parse worker failed.");
      for (const pending of pendingParseRequests.values()) {
        pending.reject(error);
      }
      pendingParseRequests.clear();
    };
    parseWorker = worker;
  }
  return parseWorker;
}

function parseReplayRawInWorker(replayId: string): Promise<RawReplayFramesData> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const id = nextParseRequestId++;
    pendingParseRequests.set(id, { resolve, reject });
    getParseWorker().postMessage({ id, replayId });
  }).then(
    (rawBuffer) => JSON.parse(textDecoder.decode(new Uint8Array(rawBuffer))) as RawReplayFramesData,
  );
}

interface PendingReprocessRequest {
  requestId: number;
  replayId: string;
  onProgress?: (progress: LocalReprocessProgress) => void;
  resolve: (scaffoldJson: string) => void;
  reject: (error: Error) => void;
}

// Keep the reprocess worker alive across runs so the compiled subtr-actor WASM
// module and decompressed/parsed MistakeModels stay warm in worker memory.
let reprocessWorker: Worker | null = null;
let nextReprocessRequestId = 1;
let activeReprocess: PendingReprocessRequest | null = null;
const queuedReprocesses: PendingReprocessRequest[] = [];

function startNextReprocess(): void {
  if (activeReprocess || queuedReprocesses.length === 0) return;
  const next = queuedReprocesses.shift()!;
  activeReprocess = next;
  getReprocessWorker().postMessage({
    type: "compute",
    requestId: next.requestId,
    replayId: next.replayId,
  });
}

function getReprocessWorker(): Worker {
  if (!reprocessWorker) {
    const worker = new Worker(new URL("./reprocess.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<LocalReprocessWorkerMessage>) => {
      const message = event.data;
      const current = activeReprocess;
      if (!current || current.requestId !== message.requestId) return;
      if (message.type === "progress") {
        current.onProgress?.({
          stage: message.stage,
          message: message.message,
          progress: message.progress,
          loadedBytes: message.loadedBytes,
          totalBytes: message.totalBytes,
        });
        return;
      }

      activeReprocess = null;
      if (message.type === "complete") {
        current.resolve(message.scaffoldJson);
      } else {
        current.reject(new Error(message.message));
      }
      startNextReprocess();
    };
    worker.onerror = (event) => {
      if (reprocessWorker === worker) {
        reprocessWorker = null;
      }
      worker.terminate();
      const error = new Error(event.message || "Local reprocess worker failed.");
      if (activeReprocess) {
        const current = activeReprocess;
        activeReprocess = null;
        current.reject(error);
      }
      while (queuedReprocesses.length > 0) {
        queuedReprocesses.shift()!.reject(error);
      }
    };
    reprocessWorker = worker;
  }
  return reprocessWorker;
}

// Run the subtr-actor WASM stats-timeline collector on a replay entirely in the
// browser and return the raw JSON scaffold text (the same artifact the server
// computes from subtr-actor). Used by the client-side reprocess flow: trusted
// users spend their own compute to regenerate a replay's analysis, then upload
// this scaffold for the server to persist without re-running subtr-actor. The
// text is returned as a string on purpose — callers splice it straight into the
// request body to avoid re-stringifying a multi-MB payload.
export async function computeStatsTimelineScaffoldJson(
  replayId: string,
  onProgress?: (progress: LocalReprocessProgress) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    queuedReprocesses.push({
      requestId: nextReprocessRequestId++,
      replayId,
      onProgress,
      resolve,
      reject,
    });
    startNextReprocess();
  });
}

export function preloadReplay(replayId: string): Promise<ReplayLoadResult> {
  let pending = replayLoadCache.get(replayId);
  if (!pending) {
    pending = (async () => {
      if (typeof Worker !== "undefined") {
        const [raw, playerModule] = await Promise.all([
          parseReplayRawInWorker(replayId),
          import("@rlrml/player"),
        ]);
        const replay = await playerModule.normalizeReplayDataAsync(raw);
        return { raw, replay };
      }

      const [response, playerModule] = await Promise.all([
        fetch(`/api/v1/replays/${encodeURIComponent(replayId)}/file`),
        import("@rlrml/player"),
      ]);
      if (!response.ok) {
        throw new Error(`Failed to download replay (${response.status})`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      return playerModule.loadReplay(bytes);
    })();
    pending.catch(() => {
      if (replayLoadCache.get(replayId) === pending) {
        replayLoadCache.delete(replayId);
      }
    });
    replayLoadCache.set(replayId, pending);
  }
  return pending;
}

export async function preloadReplayModel(replayId: string): Promise<ReplayModel> {
  return (await preloadReplay(replayId)).replay;
}
