/**
 * The app's link to its server (madarch-64o5.85): one place that knows the server cannot be reached, one retry schedule
 * and one recovered state. A request that fails at the network level, or a proxy's 503 while the server starts, reports
 * the loss; a probe asks the server again with backoff until it answers. The reader
 * sees one calm line with the next retry, never a request's own words.
 */
import { useSyncExternalStore } from 'react';

/** Why the server cannot answer: it is not there, or it says it is starting. */
export type UnreachableReason = 'offline' | 'starting';

/** Why the catalogue cannot answer yet: publication is `pending`, or it `failed`. */
export interface PublicationState {
  readonly status: 'pending' | 'failed';
  /** The server's own words for a failure; null for a publication still under way. */
  readonly message: string | null;
}

/** What the app knows of the link and which consumers need to recover. */
export interface ConnectionState {
  readonly offline: boolean;
  readonly reason: UnreachableReason | null;
  /** How many probe attempts have been made since the loss. */
  readonly attempt: number;
  /** The epoch millisecond of the next probe, or null while one is under way. */
  readonly nextRetryAt: number | null;
  /** Grows when a return from offline requires reads to be revalidated. */
  readonly generation: number;
  /** Grows on every return from offline, including when the stream reconnects on its own. */
  readonly recovery: number;
  /** True for a short while after a return, while the frame says «Связь восстановлена». */
  readonly restored: boolean;
  /** Non-null when catalogue publication is pending or failed, closing catalogue-dependent reads. */
  readonly publication: PublicationState | null;
  /** Wait in milliseconds before the next status check while publication is blocked. */
  readonly publicationRetryAfterMs: number;
  /** True after going offline inside the framed app until a fresh `/api/status` confirms readiness. */
  readonly statusStale: boolean;
  /** Monotonic gate epoch: guards against stale in-flight status and catalogue responses. */
  readonly publicationEpoch: number;
}

type Listener = () => void;

/** The wait before each probe, in milliseconds: quick at first, then far enough apart not to hammer a sleeping server. */
const RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 10_000] as const;
/** How long «Связь восстановлена» stays after the server answers. */
const RESTORED_MS = 2000;

let offline = false;
let failedHttpRead = false;
let reason: UnreachableReason | null = null;
let attempt = 0;
let nextRetryAt: number | null = null;
let generation = 0;
let recovery = 0;
let restored = false;
let publication: PublicationState | null = null;
let publicationRetryAfterMs = 1000;
let statusStale = false;
let publicationEpoch = 0;
let publishedEpoch = 0;
let statusGateActive = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let restoredTimer: ReturnType<typeof setTimeout> | undefined;
let probe: (() => Promise<void>) | undefined;
const listeners = new Set<Listener>();
const gateCloseListeners = new Set<() => void>();
let snapshot: ConnectionState = {
  offline: false,
  reason: null,
  attempt: 0,
  nextRetryAt: null,
  generation: 0,
  recovery: 0,
  restored: false,
  publication: null,
  publicationRetryAfterMs: 1000,
  statusStale: false,
  publicationEpoch: 0,
};

function publish(): void {
  snapshot = {
    offline,
    reason,
    attempt,
    nextRetryAt,
    generation,
    recovery,
    restored,
    publication,
    publicationRetryAfterMs,
    statusStale,
    publicationEpoch,
  };
  for (const listener of listeners) listener();
}

function schedule(): void {
  if (timer !== undefined || probe === undefined) return;
  const wait = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)] as number;
  nextRetryAt = Date.now() + wait;
  publish();
  timer = setTimeout(() => {
    timer = undefined;
    nextRetryAt = null;
    void askAgain();
  }, wait);
}

/** One probe: the app's own read of the server, whose success is what returns the connection. */
async function askAgain(): Promise<void> {
  if (!offline) return;
  attempt += 1;
  nextRetryAt = null;
  publish();
  const ask = probe;
  if (ask === undefined) return;
  try {
    await ask();
  } catch {
    // Still unreachable: the next probe is scheduled below.
  }
  if (offline) schedule();
}

/**
 * Reports a request that could not reach the server. A 503 is the server saying it is starting, and that reason stays
 * until the server answers: a probe's connection refusal in the same restart must not turn a restart into a lost tunnel.
 */
export function reportOffline(why: UnreachableReason = 'offline', options?: { readonly stream?: boolean }): void {
  if (options?.stream !== true) failedHttpRead = true;
  const nextReason: UnreachableReason = why === 'starting' || reason === 'starting' ? 'starting' : 'offline';
  let changed = false;
  if (statusGateActive) {
    if (!statusStale) {
      statusStale = true;
      changed = true;
    }
    publicationEpoch += 1;
  }
  if (!offline) {
    offline = true;
    reason = nextReason;
    attempt = 0;
    restored = false;
    if (restoredTimer !== undefined) {
      clearTimeout(restoredTimer);
      restoredTimer = undefined;
    }
    changed = true;
  } else if (reason !== nextReason) {
    reason = nextReason;
    changed = true;
  }
  if (changed) publish();
  schedule();
}

/**
 * A recovered HTTP read may need to repeat the requests that failed. A connection lost only by the stream recovers
 * through its opening snapshot, even when the app's probe answers before the stream reconnects.
 */
export function reportOnline(options: { readonly revalidate?: boolean } = {}): void {
  const revalidate = options.revalidate ?? failedHttpRead;
  if (!offline) return;
  offline = false;
  failedHttpRead = false;
  reason = null;
  attempt = 0;
  if (timer !== undefined) {
    clearTimeout(timer);
    timer = undefined;
  }
  nextRetryAt = null;
  if (revalidate) generation += 1;
  recovery += 1;
  restored = true;
  if (restoredTimer !== undefined) clearTimeout(restoredTimer);
  restoredTimer = setTimeout(() => {
    restoredTimer = undefined;
    restored = false;
    publish();
  }, RESTORED_MS);
  publish();
}

/** Marks the framed app as the owner of status-gated offline recovery. */
export function registerStatusGate(): () => void {
  statusGateActive = true;
  return () => {
    statusGateActive = false;
    publication = null;
    publicationRetryAfterMs = 1000;
    statusStale = false;
    publicationEpoch = 0;
    publishedEpoch = 0;
    publish();
  };
}

/** Notifies command/read layers immediately whenever the publication gate closes. */
export function onPublicationGateClosed(listener: () => void): () => void {
  gateCloseListeners.add(listener);
  return () => { gateCloseListeners.delete(listener); };
}

export function currentPublicationEpoch(): number {
  return publicationEpoch;
}

export function isCatalogueGateOpen(): boolean {
  return !offline && publication === null && !statusStale;
}

/** Closes or updates the shared publication gate without affecting connection offline state. */
export function reportPublication(next: PublicationState, retryAfterMs?: number, startedEpoch?: number): void {
  if (startedEpoch !== undefined && startedEpoch < publishedEpoch) return;
  const nextWait = next.status === 'pending'
    ? Math.max(1000, retryAfterMs ?? 1000)
    : Math.max(5000, retryAfterMs ?? 5000);
  if (publication !== null && publication.status === next.status && publication.message === next.message && (!statusStale || offline)) {
    if (nextWait > publicationRetryAfterMs) {
      publicationRetryAfterMs = nextWait;
      publish();
    }
    return;
  }
  publication = next;
  publicationRetryAfterMs = nextWait;
  if (!offline) statusStale = false;
  publicationEpoch += 1;
  for (const listener of gateCloseListeners) listener();
  publish();
}

/** Opens the shared publication gate only when a fresh `/api/status` confirms `published` at the current epoch. */
export function confirmPublicationPublished(startedEpoch: number): boolean {
  if (startedEpoch !== publicationEpoch) return false;
  if (publication === null && !statusStale) {
    publishedEpoch = Math.max(publishedEpoch, publicationEpoch);
    return true;
  }
  publication = null;
  publicationRetryAfterMs = 1000;
  statusStale = false;
  publicationEpoch += 1;
  publishedEpoch = publicationEpoch;
  publish();
  return true;
}

/** Clears standalone publication state when no status gate or readers remain active. */
export function resetPublicationWhenIdle(): void {
  if (statusGateActive || offline) return;
  if (publication === null && !statusStale && publicationRetryAfterMs === 1000) return;
  publication = null;
  publicationRetryAfterMs = 1000;
  statusStale = false;
  publicationEpoch += 1;
  publish();
}

/** A reader's «Повторить сейчас»: probe at once, and let the normal schedule follow a failure. */
export function retryNow(): void {
  if (!offline) return;
  if (timer !== undefined) {
    clearTimeout(timer);
    timer = undefined;
  }
  attempt = 0;
  nextRetryAt = null;
  publish();
  void askAgain();
}

/** Registers the app's probe (one GET to the server); returns the way to unregister it. */
export function setConnectionProbe(next: () => Promise<void>): () => void {
  probe = next;
  if (offline) schedule();
  return () => {
    if (probe !== next) return;
    probe = undefined;
    forgetConnection();
  };
}

/** Forgets the link's state: an app that went away leaves the next mount a fresh line to the server. */
function forgetConnection(): void {
  if (timer !== undefined) {
    clearTimeout(timer);
    timer = undefined;
  }
  if (restoredTimer !== undefined) {
    clearTimeout(restoredTimer);
    restoredTimer = undefined;
  }
  offline = false;
  failedHttpRead = false;
  reason = null;
  attempt = 0;
  nextRetryAt = null;
  generation = 0;
  recovery = 0;
  restored = false;
  publication = null;
  publicationRetryAfterMs = 1000;
  statusStale = false;
  publicationEpoch = 0;
  publishedEpoch = 0;
  statusGateActive = false;
  publish();
}

/** The current recovery count: a read records the one it answered under, so a return from offline is a new read. */
export function connectionGeneration(): number {
  return generation;
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function connectionState(): ConnectionState { return snapshot; }

/** The link's state, for the frame's one calm line and for every read that must ask again after a return. */
export function useConnection(): ConnectionState {
  return useSyncExternalStore(subscribe, connectionState, connectionState);
}
