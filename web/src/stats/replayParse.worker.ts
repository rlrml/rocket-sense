import initSubtrActor, { get_replay_frames_data_json_with_progress } from "@rlrml/subtr-actor";

type ParseWorkerRequest = {
  id: number;
  replayId: string;
};

type ParseWorkerResponse =
  | { id: number; ok: true; rawBuffer: ArrayBuffer }
  | { id: number; ok: false; message: string };

const workerScope = globalThis as unknown as {
  postMessage(message: ParseWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<ParseWorkerRequest>) => void) | null;
};

let initPromise: Promise<unknown> | null = null;

function ensureSubtrActorInitialized(): Promise<unknown> {
  if (!initPromise) {
    initPromise = initSubtrActor().catch((error: unknown) => {
      initPromise = null;
      throw error;
    });
  }
  return initPromise;
}

async function parseReplayToJsonBuffer(replayId: string): Promise<ArrayBuffer> {
  const [, response] = await Promise.all([
    ensureSubtrActorInitialized(),
    fetch(`/api/v1/replays/${encodeURIComponent(replayId)}/file`),
  ]);
  if (!response.ok) {
    throw new Error(`Failed to download replay (${response.status})`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const rawJsonBytes = get_replay_frames_data_json_with_progress(bytes, () => {}, 1000);
  if (
    rawJsonBytes.byteOffset === 0 &&
    rawJsonBytes.byteLength === rawJsonBytes.buffer.byteLength &&
    rawJsonBytes.buffer instanceof ArrayBuffer
  ) {
    return rawJsonBytes.buffer;
  }
  return rawJsonBytes.slice().buffer;
}

workerScope.onmessage = (event: MessageEvent<ParseWorkerRequest>) => {
  const { id, replayId } = event.data;
  parseReplayToJsonBuffer(replayId)
    .then((rawBuffer) => {
      workerScope.postMessage({ id, ok: true, rawBuffer }, [rawBuffer]);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      workerScope.postMessage({ id, ok: false, message });
    });
};
