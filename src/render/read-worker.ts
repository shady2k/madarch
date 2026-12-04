/**
 * Isolated read/layout workers (ALX-2181): one explicitly bounded pool of worker processes, an idle worker reused for
 * the next read, and an active request that owns its deadline and its worker.
 *
 * Why a pool and not a worker per page: a worker process holds a PostgreSQL pool and a rendering child of its own, and a
 * warm worker costs about the memory of the fill role (the lesson records a fill peak of 213 MB of RSS in the process
 * plus 12 MB of the server, against 1 127 MB for what it replaced). With one worker per concurrent page a burst of tabs
 * multiplied that by the number of open reads; the pool is bounded instead, and a read that waits for a slot waits under
 * its own deadline rather than opening a fifty-first connection.
 */
import { rmSync } from 'node:fs';
import type { PoolConfig } from 'pg';
import type { GraphqlAnswer, GraphqlOperation } from '../graph/graphql-execute.js';
import type { DiagramNeighbourhood } from '../graph/graphql-read.js';
import type { DiagramAnswer, DiagramRequest } from './diagram-render.js';
import { requestStage } from '../server/stage.js';
import { withSpan } from '../obs/trace.js';

/**
 * The most worker processes one server keeps for its reads. A budget, not a coincidence: a 4 vCPU box with 8 GiB is the
 * shape the wiki's acceptance runs take, a worker's own residents are one PostgreSQL connection, one Node runtime and a
 * layout child only while a diagram renders, so four reads in flight leave room for the api role, the fill child and the
 * store's server on that box. A wait for the fifth read is bounded by that read's own deadline, never by a promise that
 * never settles.
 */
export const MAX_READ_WORKERS = 4;

export interface ReadDescriptor {
  readonly folder: string;
  readonly connection: PoolConfig;
  /** The product's store folder and the knowledge root its logs stand under, when the caller reads logs too. */
  readonly store?: string;
  readonly knowledgeRoot?: string;
  readonly sourceRevisions?: { readonly seq: number; readonly commits: ReadonlyMap<string, string> };
}
export type ReadWork =
  | { readonly kind: 'graphql'; readonly descriptor: ReadDescriptor; readonly operation: GraphqlOperation; readonly deadlineMs?: number }
  | { readonly kind: 'diagram'; readonly descriptor?: ReadDescriptor; readonly neighbourhood?: DiagramNeighbourhood; readonly request: DiagramRequest; readonly deadlineMs?: number };
type ReadThread = Worker & { ref(): void; unref(): void; /** The program this worker runs, so a slot is never handed to a request of another one. */ readWorkerUrl?: string };

/** One request waiting for a worker: its own program, and the way to stop waiting when its deadline passes. */
interface Waiting {
  readonly workerUrl: URL | undefined;
  readonly resolve: (worker: ReadThread) => void;
  readonly reject: (error: Error) => void;
  detached: boolean;
}

/** The program a worker runs, compared by address: the compiled binary and a checkout name the same worker differently. */
function programOf(workerUrl: URL | undefined): string {
  return workerUrl === undefined ? '' : workerUrl.href;
}

/**
 * The pool: workers that answered and were given back, workers busy with a request, and the requests waiting for one.
 * A worker that failed or timed out is terminated and never answered from again — a message it still posts is killed by
 * the request that owned it — so the pool only ever holds a worker that finished its last read.
 *
 * A slot is a process and a program: the budget `MAX_READ_WORKERS` bounds the processes of every program together, and a
 * worker is reused only for the program it runs (the review of ALX-2200, finding 8). A request of another program that
 * finds every slot taken gives an idle worker of the wrong program back — terminating it is free, its next request opens
 * the program it needs — and finds a slot it may use.
 */
class ReadPool {
  private readonly idle: ReadThread[] = [];
  private live = 0;
  private readonly waiting: Waiting[] = [];

  /** One worker for this request: an idle one of its program, a new one under the cap, and otherwise the head of the queue. */
  async acquire(workerUrl: URL | undefined, signal: AbortSignal): Promise<ReadThread> {
    const held = this.takeIdle(workerUrl);
    if (held !== undefined) return held;
    if (this.live < MAX_READ_WORKERS) return this.open(workerUrl);
    // Every slot is taken by another program's idle worker: one of them is given back, and its slot becomes this one.
    if (this.dropIdle()) return this.open(workerUrl);
    if (signal.aborted) throw signal.reason as Error;
    return await new Promise<ReadThread>((resolve, reject) => {
      const entry: Waiting = { workerUrl, resolve, reject, detached: false };
      const leave = (): void => {
        if (entry.detached) return;
        entry.detached = true;
        const at = this.waiting.indexOf(entry);
        if (at !== -1) this.waiting.splice(at, 1);
        reject(signal.reason as Error);
      };
      signal.addEventListener('abort', leave, { once: true });
      this.waiting.push(entry);
    });
  }

  /** Gives a worker back: healthy ones wait for a request of their own program, a broken one is terminated. */
  release(worker: ReadThread, healthy: boolean): void {
    worker.onmessage = null;
    worker.onerror = null;
    if (!healthy) {
      worker.terminate();
      this.live -= 1;
      this.serve();
      return;
    }
    worker.unref();
    this.idle.push(worker);
    this.serve();
  }

  /** An idle worker of this program, taken from the pool and referenced again, or none. */
  private takeIdle(workerUrl: URL | undefined): ReadThread | undefined {
    const wanted = programOf(workerUrl);
    const at = this.idle.findLastIndex(worker => worker.readWorkerUrl === wanted);
    if (at === -1) return undefined;
    const [held] = this.idle.splice(at, 1);
    held!.ref();
    return held;
  }

  /** Gives one idle worker of any other program back: it holds a slot and answers no request that is waiting. */
  private dropIdle(): boolean {
    const held = this.idle.pop();
    if (held === undefined) return false;
    held.terminate();
    this.live -= 1;
    return true;
  }

  /** Answers as many waiting requests as the budget and their programs allow, in the order they arrived. */
  private serve(): void {
    while (this.waiting.length > 0) {
      const next = this.waiting[0]!;
      if (next.detached) { this.waiting.shift(); continue; }
      const match = this.takeIdle(next.workerUrl);
      if (match !== undefined) { this.waiting.shift(); next.resolve(match); continue; }
      if (this.live < MAX_READ_WORKERS) { this.waiting.shift(); this.open(next.workerUrl).then(next.resolve, next.reject); continue; }
      if (this.dropIdle()) continue;
      // Every slot is busy with another request: this one waits for the slot that frees next.
      return;
    }
  }

  private async open(workerUrl: URL | undefined): Promise<ReadThread> {
    this.live += 1;
    try {
      // The compiled binary carries the worker beside itself; a checkout runs the source.
      const worker = (workerUrl === undefined
        ? new Worker(Bun.embeddedFiles.length > 0 ? new URL('./src/graph/read-worker.js', import.meta.url) : new URL('../graph/read-worker.ts', import.meta.url))
        : new Worker(workerUrl.href)) as ReadThread;
      worker.readWorkerUrl = programOf(workerUrl);
      worker.ref();
      return worker;
    } catch (error) {
      // A worker the runtime refused is no slot held: the request fails and the next one may open its own.
      this.live -= 1;
      throw error;
    }
  }
}

const pool = new ReadPool();

export function readWorker<T extends ReadWork>(work: Promise<T> | T, deadlineMs: number, workerUrl?: URL): Promise<T extends { kind: 'graphql' } ? GraphqlAnswer : DiagramAnswer> {
  type Answer = T extends { kind: 'graphql' } ? GraphqlAnswer : DiagramAnswer;
  const stage = requestStage.getStore();
  return new Promise((resolve, reject) => {
    let worker: ReadThread | undefined;
    let renderer: number | undefined;
    let folder: string | undefined;
    let erdFallback: Extract<DiagramAnswer, { html: string }> | undefined;
    let finished = false;
    let finishStage: (() => void) | undefined;
    const abort = new AbortController();
    const markStage = (name: string): void => {
      finishStage?.();
      const spanName = name.startsWith('reading') ? 'diagram.read' : name.startsWith('folding') ? 'diagram.fold' : 'diagram.layout';
      void withSpan(spanName, {}, () => new Promise<void>((done) => { finishStage = done; }));
      stage?.stage(name);
    };
    const cleanRenderer = (): void => {
      if (renderer !== undefined) { try { process.kill(renderer, 'SIGKILL'); } catch { /* already exited */ } }
      if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
    };
    const stop = (error: Error): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      finishStage?.();
      cleanRenderer();
      // The worker holding a request that failed or timed out cannot be trusted with the next one: it is terminated, and
      // its slot opens for the request waiting behind it.
      if (worker !== undefined) pool.release(worker, false);
      else abort.abort(error);
      if (error.name === 'TimeoutError' && erdFallback !== undefined) {
        resolve({ ...erdFallback, status: 504, diagnostic: error.message } as Answer);
      } else reject(error);
    };
    const timer = setTimeout(() => stop(new DOMException(`the read did not finish within ${String(deadlineMs)} ms`, 'TimeoutError')), deadlineMs);
    void Promise.resolve(work).then(async (asked) => {
      if (finished) return;
      const held = await pool.acquire(workerUrl, abort.signal);
      if (finished) { pool.release(held, true); return; }
      worker = held;
      held.onerror = (event) => { event.preventDefault(); stop(new Error(event.message)); };
      held.onmessage = (event: MessageEvent) => {
        const message = event.data as { kind: string; stage?: string; pid?: number; folder?: string; answer?: DiagramAnswer | GraphqlAnswer; message?: string };
        if (finished) {
          if (message.kind === 'renderer' && message.pid !== undefined) { try { process.kill(message.pid, 'SIGKILL'); } catch { /* already gone */ } }
          return;
        }
        if (message.kind === 'stage') { markStage(message.stage ?? 'rendering'); return; }
        if (message.kind === 'renderer') { renderer = message.pid; folder = message.folder; return; }
        if (message.kind === 'erd-fallback' && asked.kind === 'diagram' && message.answer !== undefined && 'html' in message.answer) {
          erdFallback = message.answer;
          return;
        }
        if (message.kind === 'error') { stop(new Error(message.message ?? 'the read worker failed')); return; }
        if (message.kind !== 'read-complete') return;
        finished = true;
        clearTimeout(timer);
        finishStage?.();
        renderer = undefined;
        folder = undefined;
        pool.release(held, true);
        resolve(message.answer as Answer);
      };
      held.postMessage({ ...asked, deadlineMs });
    }).catch((error: unknown) => stop(error instanceof Error ? error : new Error(String(error))));
  });
}
