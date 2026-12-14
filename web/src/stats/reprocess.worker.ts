import initSubtrActor, {
  get_replay_frames_data,
  get_stats_timeline_json,
} from "@rlrml/subtr-actor";
import initMistakes, {
  detect_all_players_with_models,
  MistakeModels,
} from "@rocket-sense/mistakes";
import mistakeModelsUrl from "@rocket-sense/mistakes/mistake_models.json.gz?url";

type WorkerRequest = {
  type: "compute";
  requestId: number;
  replayId: string;
};

type ProgressStage = "initializing" | "downloading" | "processing" | "encoding";

type WorkerResponse =
  | {
      type: "progress";
      requestId: number;
      stage: ProgressStage;
      message: string;
      progress: number | null;
      loadedBytes?: number;
      totalBytes?: number;
    }
  | { type: "complete"; requestId: number; scaffoldJson: string }
  | { type: "error"; requestId: number; message: string };

const workerScope = globalThis as unknown as {
  postMessage(message: WorkerResponse): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
};
const decoder = new TextDecoder();

let subtrActorInitPromise: Promise<unknown> | null = null;
let mistakeModelsPromise: Promise<MistakeModels> | null = null;

function ensureSubtrActorInitialized(): Promise<unknown> {
  if (!subtrActorInitPromise) {
    subtrActorInitPromise = initSubtrActor().catch((error: unknown) => {
      subtrActorInitPromise = null;
      throw error;
    });
  }
  return subtrActorInitPromise;
}

function post(message: WorkerResponse) {
  workerScope.postMessage(message);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function replayFileUrl(replayId: string): string {
  return `/api/v1/replays/${encodeURIComponent(replayId)}/file`;
}

function loadMistakeModels(): Promise<MistakeModels> {
  if (!mistakeModelsPromise) {
    mistakeModelsPromise = (async () => {
      await initMistakes();
      const response = await fetch(mistakeModelsUrl);
      if (!response.ok) {
        throw new Error(`Fetching mistake models failed (${response.status})`);
      }
      const body = await response.arrayBuffer();
      const bytes = new Uint8Array(body);
      const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
      const artifactJson = isGzip
        ? await new Response(
            new Blob([body]).stream().pipeThrough(new DecompressionStream("gzip")),
          ).text()
        : decoder.decode(body);
      return new MistakeModels(artifactJson);
    })().catch((error: unknown) => {
      mistakeModelsPromise = null;
      throw error;
    });
  }
  return mistakeModelsPromise;
}

async function collectMistakes(raw: unknown): Promise<unknown> {
  const models = await loadMistakeModels();
  return detect_all_players_with_models(raw, undefined, models);
}

function spliceMistakesIntoScaffoldJson(scaffoldText: string, mistakes: unknown): string {
  const trimmed = scaffoldText.trim();
  const mistakesJson = JSON.stringify(mistakes);
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    const body = trimmed.slice(0, -1).trimEnd();
    const separator = body === "{" ? "" : ",";
    return `${body}${separator}"mistakes":${mistakesJson}}`;
  }
  const scaffold = JSON.parse(scaffoldText) as Record<string, unknown>;
  scaffold.mistakes = mistakes;
  return JSON.stringify(scaffold);
}

async function readResponseBytes(requestId: number, response: Response): Promise<Uint8Array> {
  const totalBytesHeader = response.headers.get("content-length");
  const totalBytes = totalBytesHeader ? Number(totalBytesHeader) : undefined;

  if (!response.body) {
    const buffer = await response.arrayBuffer();
    const loadedBytes = buffer.byteLength;
    post({
      type: "progress",
      requestId,
      stage: "downloading",
      message: "Downloaded replay",
      progress: 1,
      loadedBytes,
      totalBytes: totalBytes || loadedBytes,
    });
    return new Uint8Array(buffer);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loadedBytes = 0;
  let lastReportedProgress = -1;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    chunks.push(value);
    loadedBytes += value.byteLength;

    const progress =
      totalBytes && Number.isFinite(totalBytes) && totalBytes > 0 ? loadedBytes / totalBytes : null;
    if (progress === null || progress - lastReportedProgress >= 0.01 || progress === 1) {
      lastReportedProgress = progress ?? lastReportedProgress;
      post({
        type: "progress",
        requestId,
        stage: "downloading",
        message: "Downloading replay",
        progress,
        loadedBytes,
        totalBytes,
      });
    }
  }

  const bytes = new Uint8Array(loadedBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  post({
    type: "progress",
    requestId,
    stage: "downloading",
    message: "Downloaded replay",
    progress: 1,
    loadedBytes,
    totalBytes: totalBytes || loadedBytes,
  });
  return bytes;
}

async function computeScaffoldJson(requestId: number, replayId: string): Promise<string> {
  post({
    type: "progress",
    requestId,
    stage: "initializing",
    message: "Initializing replay analyzer",
    progress: null,
  });

  // Overlap WASM initialization, mistake model decompression/parsing, and the
  // replay binary download instead of waiting on them sequentially.
  const subtrInit = ensureSubtrActorInitialized();
  const modelsReady = loadMistakeModels();
  const responsePromise = fetch(replayFileUrl(replayId));

  post({
    type: "progress",
    requestId,
    stage: "downloading",
    message: "Downloading replay",
    progress: null,
  });
  const response = await responsePromise;
  if (!response.ok) {
    throw new Error(`Failed to download replay (${response.status})`);
  }

  const bytes = await readResponseBytes(requestId, response);
  await subtrInit;
  post({
    type: "progress",
    requestId,
    stage: "processing",
    message: "Processing replay frames and mistakes",
    progress: null,
  });
  const scaffoldBytes = get_stats_timeline_json(bytes);
  const rawFrames = get_replay_frames_data(bytes);
  await modelsReady;
  const mistakes = await collectMistakes(rawFrames);

  post({
    type: "progress",
    requestId,
    stage: "encoding",
    message: "Preparing upload",
    progress: null,
  });
  return spliceMistakesIntoScaffoldJson(decoder.decode(scaffoldBytes), mistakes);
}

workerScope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  if (event.data.type !== "compute") return;
  const { requestId, replayId } = event.data;

  computeScaffoldJson(requestId, replayId)
    .then((scaffoldJson) => post({ type: "complete", requestId, scaffoldJson }))
    .catch((error: unknown) => post({ type: "error", requestId, message: errorMessage(error) }));
};
