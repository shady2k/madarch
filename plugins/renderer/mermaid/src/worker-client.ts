import type { RenderInput } from "@madarch/contract-renderer";
import type { PluginContext } from "@madarch/plugin-api";
type Reply = { svg: string } | { error: string };
type Pending = Map<number, (reply: Reply) => void>;
type Request = { id: number; input: RenderInput; source: string };
function spawnWorker() {
  const entry = new URL("./engine.ts", import.meta.url);
  if (entry.pathname.startsWith("/$bunfs/")) entry.pathname = "/$bunfs/root/plugins/renderer/mermaid/src/engine.js";
  return new Worker(entry);
}
export async function startWorker(ctx: PluginContext) {
  ctx.signal.throwIfAborted();
  const worker = spawnWorker();
  const listeners = new AbortController();
  const events = { signal: listeners.signal };
  const pending: Pending = new Map();
  const ready = Promise.withResolvers<undefined>();
  let closed: string | undefined;
  let sequence = 0;
  function close(error: string) {
    if (closed !== undefined) return;
    closed = error;
    listeners.abort();
    worker.terminate();
    ready.reject(new Error(error));
    for (const resolve of pending.values()) resolve({ error });
    pending.clear();
  }
  const stop = close.bind(undefined, "Mermaid renderer plugin is stopped");
  ctx.effect(() => stop);
  ctx.signal.addEventListener("abort", stop, events);
  watchFailure(worker, close, events);
  worker.addEventListener(
    "message",
    ({ data }: MessageEvent<"ready" | (Reply & { id: number })>) => {
      if (data === "ready") ready.resolve(undefined);
      else pending.get(data.id)?.(data);
    },
    events,
  );
  await ready.promise;
  ctx.signal.throwIfAborted();
  return (input: RenderInput, source: string, signal?: AbortSignal) => {
    if (closed !== undefined) throw new Error(closed);
    return request(worker, pending, { id: ++sequence, input, source }, signal);
  };
}
function watchFailure(worker: Worker, close: (error: string) => void, events: AddEventListenerOptions) {
  function failed(event: Event) {
    event.preventDefault();
    close(event instanceof ErrorEvent ? event.message : "Mermaid renderer worker failed");
  }
  for (const type of ["close", "error", "messageerror"]) worker.addEventListener(type, failed, events);
}
async function request(worker: Worker, pending: Pending, message: Request, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const reply = Promise.withResolvers<Reply>();
  const abort = () => {
    reply.resolve({ error: "Mermaid render aborted" });
  };
  pending.set(message.id, reply.resolve);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    worker.postMessage(message);
    const result = await reply.promise;
    if ("error" in result) throw new Error(result.error);
    return result.svg;
  } finally {
    signal?.removeEventListener("abort", abort);
    pending.delete(message.id);
  }
}
