/**
 * The pinned text index's build (ADR 0042, "R3 pinned-text index design"): a lazy, deduplicated job on the store's one
 * queue, claimed by the fill role, which reads the missing blobs through the plugin host and publishes the snapshot's
 * revision. The reader never waits for it — the first `search_entities` for an unbuilt revision enqueues it and answers
 * `coverage.sourceText: 'unavailable'` with `PINNED_TEXT_INDEX_LAGGING` — and an unchanged blob is never read twice.
 *
 * The job carries the snapshot it was asked for, so the worker does not have to recompute the membership the reader
 * already resolved: pins, the exact pin set, the revision and every canonical file tuple. A revision already sealed as
 * ready returns immediately without walking the corpus; otherwise missing payloads are read and cached by immutable
 * `(repository, blob)` and, before staging or sealing a completed pass, the worker resolves the corpus once in its own
 * snapshot and refuses a job whose pins, completeness or revision no longer match what the graph now states. Before
 * sealing, a revision whose domain has since gained a newer ready publication is dropped rather than sealed, so a stale
 * job cannot replace what a reader can already resolve.
 *
 * One job is one revision, and the queue's singleton key is that revision, so a hundred searches of the same unbuilt
 * snapshot make one job. The blobs are read in batches and each payload is stored as it arrives; the membership is
 * staged in batches and the publication is sealed only once every planned file has an outcome — indexed, or excluded
 * with its terminal reason (binary, over the size bound, excluded by the policy, or unreadable after the queue's own
 * last attempt).
 */
import type { OuterTransaction } from '../history-types.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { payloadKeyOf, pinnedTextIndex, type PinnedTextBlobKey, type PinnedTextMember, type PinnedTextPayload, type PinnedTextPublication } from '../adapters/pinned-text-index.js';
import type { ClaimedJob, QueueService } from '../fill/queue.js';
import { readPublishedManifest } from '../graph/manifest-publication.js';
import { resolveFileText } from './file-text-kind.js';
import { pinnedTextCorpusIn, type PinnedFileFact } from '../graph/records.js';
import { readPinnedTextFillIncompleteIn } from '../graph/fill-state.js';
import { describeReadFailure } from '../plugin/wire.js';
import {
  PINNED_TEXT_INDEX_FORMAT, PINNED_TEXT_MAX_BYTES, PINNED_TEXT_OBJECT_FORMAT,
  pinnedTextPinsText, pinnedTextPolicy, pinnedTextRepositorySnapshot, pinnedTextSourceRevision,
  type PinnedTextOmissionCode, type PinnedTextPin, type PinnedTextSnapshotFile,
} from './pinned-text-revision.js';
import type { FileTextResult } from './file-text-shape.js';

const WHERE = 'src/knowledge/pinned-text-build.ts';

/** The queue a pinned text revision is built on: the store's one queue, beside the fills and the file reads. Its
 * declaration lives in `src/adapters/queue-definition.ts`, the one source central store preparation installs. */
import { PINNED_TEXT_QUEUE, PINNED_TEXT_QUEUE_DECLARATION } from '../adapters/queue-definition.js';
export { PINNED_TEXT_QUEUE, PINNED_TEXT_QUEUE_DECLARATION };

/** How many blobs one pass reads before it stages what it has: bounded work, bounded memory, a queue that can be swept. */
export const PINNED_TEXT_READ_BATCH = 16;

/** How many members one staging statement writes. */
export const PINNED_TEXT_STAGE_BATCH = 200;

/** The plugin that reads a repository's blobs, as the file-text queue names it. */
export const PINNED_TEXT_PLUGIN = 'plugins/git';

/** One file the job plans: its canonical tuple and either the blob to read or the terminal reason it holds none. */
export type PinnedTextJobFile = PinnedTextSnapshotFile;

/** What one build job states: the publication it publishes and the snapshot it publishes. */
export interface PinnedTextBuildJob {
  /** The reader population the publication serves; a stable name, not a pin set. */
  readonly domain: string;

  readonly pins: readonly PinnedTextPin[];
  /** The exact pin set, as the publication names it. */
  readonly pinsText: string;
  readonly revision: string;
  /** When the reader asked for this revision, in epoch milliseconds: the fence a seal compares a newer publication to. */
  readonly requestedAt: number;
  /** The product folder and the repositories' folders in it: what the plugin host confines a read to. */
  readonly product: string;
  readonly roots: Readonly<Record<string, string>>;
  readonly files: readonly PinnedTextJobFile[];
}

/** The store this module asks, named by the adapter's own port so no connection is opened or named here. */
type PinnedTextStore = Parameters<typeof pinnedTextIndex.stage>[0];

/** What reads one blob: the plugin host's own reader, handed in so this module holds no sandbox. */
export interface PinnedTextBlobReader {
  (ask: {
    readonly product: string;
    readonly plugin: string;
    readonly repository: string;
    readonly root: string;
    readonly blob: string;
    readonly from?: number;
    readonly fromColumn?: number;
  }): Promise<FileTextResult>;
}

/** One repository's files, as the graph states them: what a build and a read resolve the corpus through. */
export interface PinnedTextCorpusSource {
  (transaction: OuterTransaction, repositories: readonly string[]): Promise<{
    readonly pins: readonly { readonly repository: string; readonly commit: string | null }[];
    readonly files: ReadonlyMap<string, readonly PinnedFileFact[]>;
    /** The source policy of the catalogue that answered: its text and the paths it declares unreadable. */
    readonly policy: { readonly text: string; readonly exclusions: readonly string[] };
    readonly incomplete?: boolean;
  }>;
}

/** The corpus the graph states: the store's own selectors, read in the caller's snapshot (the default source). */
export async function graphPinnedTextCorpus(
  transaction: OuterTransaction, repositories: readonly string[], published?: KindsManifest,
): ReturnType<PinnedTextCorpusSource> {
  const manifest = published ?? await readPublishedManifest(transaction);
  if (manifest === undefined) throw new Error(`${WHERE}:1: the store holds no published catalogue, so no pinned text can be resolved`);
  const held = await pinnedTextCorpusIn(transaction, repositories, manifest);
  const role = resolveFileText(manifest);
  const productName = manifest.productIdentity?.name;
  const repoRole = manifest.semanticBindings?.get('repository');
  const incomplete = productName !== undefined
    ? await readPinnedTextFillIncompleteIn(transaction, productName, role.kind, repoRole?.kind)
    : false;
  return { ...held, policy: { text: pinnedTextPolicy(role), exclusions: role.exclusions }, ...(incomplete ? { incomplete: true } : {}) };
}

export interface PinnedTextBuildOptions {
  readonly readBlob: PinnedTextBlobReader;
  /** Where the membership is resolved from, read again before sealing: the graph, or a fixture's own source. */
  readonly corpus?: PinnedTextCorpusSource;
  readonly batchSize?: number;
  readonly stageBatchSize?: number;
  readonly log?: (line: string) => void;
  /**
   * True on the queue's last allowed attempt: a blob still unreadable then is a terminal `SOURCE_UNAVAILABLE` omission
   * rather than another failure, so the revision can seal and its coverage can say what it lost (a revision the reader
   * could never resolve would answer `lagging` forever).
   */
  readonly terminalOnFailure?: boolean;
  /**
   * How long one pass may spend reading before it stages what it has and asks for a continuation: a build must not hold
   * the fill role long enough for a file read to miss its deadline (ADR 0042, "Build and publish": bounded work).
   */
  readonly yieldAfterMs?: number;
}

/** Declares the build queue: one revision is one job, and a build that dies is retried once before it is dead-lettered. */
export async function declarePinnedTextIndexQueue(queue: QueueService): Promise<void> {
  let pending = pinnedTextQueueDeclarations.get(queue);
  if (pending === undefined) {
    pending = queue.declare(PINNED_TEXT_QUEUE_DECLARATION).catch(error => {
      pinnedTextQueueDeclarations.delete(queue);
      throw error;
    });
    pinnedTextQueueDeclarations.set(queue, pending);
  }
  await pending;
}

const pinnedTextQueueDeclarations = new WeakMap<QueueService, Promise<void>>();

/** Asks for one revision's build; nothing is created while an unfinished job already carries that revision. */
export async function askPinnedTextIndex(queue: QueueService, job: PinnedTextBuildJob): Promise<string | null> {
  const held = await queue.enqueue({ queue: PINNED_TEXT_QUEUE, data: job, singletonKey: job.revision });
  return held.created ? held.id : null;
}

/**
 * Asks for one revision's build, and hands back what a dead claim held: an unfinished job with this revision may be a
 * claim whose process stopped, so the queue's own recovery is asked to hand it to the next pass rather than leave the
 * revision `lagging` for the whole lease.
 */
export async function requestPinnedTextBuild(queue: QueueService, job: PinnedTextBuildJob): Promise<string | null> {
  const id = await askPinnedTextIndex(queue, job);
  if (id === null) await queue.recover(PINNED_TEXT_QUEUE).catch(() => undefined);
  return id;
}

/** The oldest builds waiting, claimed for this pass. */
export async function claimPinnedTextIndexes(queue: QueueService, limit = 1): Promise<readonly ClaimedJob<PinnedTextBuildJob>[]> {
  return await queue.claim<PinnedTextBuildJob>({ queue: PINNED_TEXT_QUEUE, limit });
}

/** The publication a job publishes. */
export function pinnedTextPublicationOf(job: PinnedTextBuildJob): PinnedTextPublication {
  return { domain: job.domain, pins: job.pinsText, sourceRevision: job.revision, requestedAt: new Date(job.requestedAt) };
}

/** The blob key one file names in the cache. */
function blobKeyOf(repository: string, blob: string): PinnedTextBlobKey {
  return { repository, blob, objectFormat: PINNED_TEXT_OBJECT_FORMAT, indexFormat: PINNED_TEXT_INDEX_FORMAT };
}

/**
 * One blob's searchable text, or the terminal reason it holds none: read in the host's own page sizes and joined back
 * into one text, never past the size bound — a larger blob is an exclusion, not a truncation.
 */
async function readPinnedTextBlob(
  job: PinnedTextBuildJob, file: Extract<PinnedTextJobFile, { readonly blob: string }>, options: PinnedTextBuildOptions,
): Promise<PinnedTextPayload> {
  const root = job.roots[file.repository];
  if (root === undefined) return { outcome: 'excluded', reason: 'PINNED_TEXT_SOURCE_UNAVAILABLE' };
  const chunks: string[] = [];
  let from: number | undefined;
  let fromColumn: number | undefined;
  for (let page = 0; page < 64; page++) {
    const answer = await options.readBlob({
      product: job.product, plugin: PINNED_TEXT_PLUGIN, repository: file.repository, root, blob: file.blob,
      ...(from === undefined ? {} : { from }),
      ...(fromColumn === undefined ? {} : { fromColumn }),
    });
    if (answer.binary) return { outcome: 'excluded', reason: 'PINNED_TEXT_BINARY' satisfies PinnedTextOmissionCode };
    if (answer.bytes > PINNED_TEXT_MAX_BYTES) return { outcome: 'excluded', reason: 'PINNED_TEXT_OVER_LIMIT' satisfies PinnedTextOmissionCode };
    chunks.push(answer.text);
    if (answer.complete || answer.next === null) return { content: chunks.join('') };
    from = answer.next.line;
    fromColumn = answer.next.column === 1 ? undefined : answer.next.column;
  }
  // Sixty-four pages of a blob under the bound is more than the bound itself: the text is not one this cache reads.
  return { outcome: 'excluded', reason: 'PINNED_TEXT_OVER_LIMIT' satisfies PinnedTextOmissionCode };
}

/**
 * The members one snapshot stages: every planned file, indexed when the cache holds its text and excluded with the
 * terminal reason it recorded. A planned file with neither is a plan the cache cannot honour, and it fails whole.
 */
function stagedMembers(
  job: PinnedTextBuildJob, outcomes: ReadonlyMap<string, 'indexed' | string>, requireAll: boolean,
  failures: ReadonlyMap<string, string> = new Map(),
): readonly PinnedTextMember[] {
  const known = (file: PinnedTextJobFile): boolean => 'omission' in file ||
    failures.has(payloadKeyOf(blobKeyOf(file.repository, file.blob))) ||
    outcomes.has(payloadKeyOf(blobKeyOf(file.repository, file.blob)));
  const planned = requireAll ? job.files : job.files.filter(known);
  return planned.map((file): PinnedTextMember => {
    if ('omission' in file) {
      return { uid: file.uid, commit: file.commit, path: file.path, repository: file.repository, omission: file.omission };
    }
    // A read that failed on the queue's last attempt is this revision's omission, never an immutable payload: the blob
    // itself is unchanged, so a later revision reads it again (ADR 0042, "Build and publish").
    const failed = failures.get(payloadKeyOf(blobKeyOf(file.repository, file.blob)));
    if (failed !== undefined) return { uid: file.uid, commit: file.commit, path: file.path, repository: file.repository, omission: failed };
    const outcome = outcomes.get(payloadKeyOf(blobKeyOf(file.repository, file.blob)));
    if (outcome === undefined) throw new Error(`${WHERE}:1: the file ${file.path} of ${file.repository} has no payload of ${file.blob} to stage`);
    if (outcome !== 'indexed') return { uid: file.uid, commit: file.commit, path: file.path, repository: file.repository, omission: outcome };
    return { uid: file.uid, commit: file.commit, path: file.path, blob: blobKeyOf(file.repository, file.blob) };
  });
}

/**
 * The snapshot the source states now, against the one the job was asked for: a job seals only what the graph still says.
 * The revision alone cannot tell this — it is computed from the job's own pins, so a repository that moved to another
 * commit without changing a file names the same revision — which is why the pins the source states now are compared with
 * the job's pins as well (ADR 0042, "Build and publish": before sealing, check the graph inputs still match).
 */
async function currentSnapshotIn(
  transaction: OuterTransaction, corpus: PinnedTextCorpusSource, job: PinnedTextBuildJob,
): Promise<{ revision: string; pinsMatch: boolean; incomplete: boolean; files: readonly PinnedTextJobFile[] }> {
  const held = await corpus(transaction, [...new Set(job.pins.map(pin => pin.repository))]);
  if (held.incomplete === true || held.pins.some(pin => pin.commit === null)) {
    return { revision: '', pinsMatch: false, incomplete: held.incomplete === true, files: [] };
  }
  const files = job.pins.flatMap(pin => pinnedTextRepositorySnapshot(pin, held.files.get(pin.repository) ?? [], held.policy.exclusions));
  const currentPins = pinnedTextPinsText(held.pins.map(pin => ({ repository: pin.repository, commit: pin.commit! })));
  return { revision: pinnedTextSourceRevision(job.pins, held.policy.text, files), pinsMatch: currentPins === job.pinsText, incomplete: false, files };
}

/** True when the graph has moved past the job's revision, pins, or completeness. */
async function isStaleJob(
  owner: PinnedTextStore, corpus: PinnedTextCorpusSource, job: PinnedTextBuildJob,
): Promise<boolean> {
  const current = await pinnedTextIndex.snapshot(owner, async transaction => await currentSnapshotIn(transaction, corpus, job));
  return current.incomplete || !current.pinsMatch || current.revision !== job.revision;
}

/** What one build answered: published, dropped, overtaken, or staged and asking for a continuation pass. */
export type PinnedTextBuildOutcome = 'sealed' | 'superseded' | 'stale' | 'continued';
export async function buildPinnedTextRevision(
  owner: PinnedTextStore, job: PinnedTextBuildJob, options: PinnedTextBuildOptions,
): Promise<PinnedTextBuildOutcome> {
  const publication = pinnedTextPublicationOf(job);
  // A revision is content-addressed: a build asked again for one already sealed has nothing to read or write.
  const ready = await pinnedTextIndex.snapshot(owner, async transaction =>
    await pinnedTextIndex.stateIn(transaction, publication) === 'ready');
  if (ready) return 'sealed';
  const corpus = options.corpus ?? graphPinnedTextCorpus;

  const files = job.files.filter((file): file is Extract<PinnedTextJobFile, { readonly blob: string }> => 'blob' in file);
  // One map from a payload key to its file: a cold build looks each blob's file up once, never by scanning the plan.
  const byKey = new Map<string, Extract<PinnedTextJobFile, { readonly blob: string }>>();
  const keys = new Map<string, PinnedTextBlobKey>();
  for (const file of files) {
    const key = payloadKeyOf(blobKeyOf(file.repository, file.blob));
    byKey.set(key, file);
    keys.set(key, blobKeyOf(file.repository, file.blob));
  }
  const missing = await pinnedTextIndex.missingPayloads(owner, [...keys.values()]);
  const batchSize = options.batchSize ?? PINNED_TEXT_READ_BATCH;
  const started = performance.now();
  let continued = false;
  const failures = new Map<string, string>();
  for (let start = 0; start < missing.length; start += batchSize) {
    const batch = missing.slice(start, start + batchSize);
    const written: { blob: PinnedTextBlobKey; payload: PinnedTextPayload }[] = [];
    for (const key of batch) {
      const file = byKey.get(payloadKeyOf(key))!;
      let payload: PinnedTextPayload;
      try {
        payload = await readPinnedTextBlob(job, file, options);
      } catch (error) {
        // The queue's own last attempt is the bounded retry: a blob still unreadable then is a terminal omission, so the
        // revision can seal and its coverage can say what it lost. Before that the job is failed and retried, unless
        // the graph already moved past it (a stale job stops instead of retrying reads for an obsolete revision).
        const message = describeReadFailure(error);
        options.log?.(`madarch pinned text: ${file.repository}/${file.path} could not be read: ${message}`);
        if (options.terminalOnFailure !== true) {
          if (await isStaleJob(owner, corpus, job)) return 'stale';
          throw error instanceof Error ? error : new Error(`${WHERE}:1: ${message}`);
        }
        failures.set(payloadKeyOf(key), 'PINNED_TEXT_SOURCE_UNAVAILABLE');
        continue;
      }
      written.push({ blob: key, payload });
    }
    await pinnedTextIndex.putPayloads(owner, written);
    // The pass's own bound: what was read is stored and staged, and a continuation asks for the rest.
    if (options.yieldAfterMs !== undefined && start + batchSize < missing.length && performance.now() - started >= options.yieldAfterMs) {
      continued = true;
      break;
    }
  }
  if (!continued && await isStaleJob(owner, corpus, job)) return 'stale';
  // What this pass knows is staged now, so a continuation resumes from the payloads the cache holds.
  const members = stagedMembers(job, await pinnedTextIndex.payloadOutcomes(owner, [...keys.values()]), !continued, failures);
  // An empty applicable scope is published too: it seals a revision of no members rather than staying `lagging` forever.
  const stageBatchSize = options.stageBatchSize ?? PINNED_TEXT_STAGE_BATCH;
  if (members.length === 0) await pinnedTextIndex.stage(owner, publication, []);
  for (let start = 0; start < members.length; start += stageBatchSize) {
    await pinnedTextIndex.stage(owner, publication, members.slice(start, start + stageBatchSize));
  }
  if (continued) return 'continued';
  return await pinnedTextIndex.sealUnlessSuperseded(owner, publication, new Date(job.requestedAt));
}

/**
 * Serves one pass of the build queue: claims a build, runs it and settles the job. A job that failed is left for its
 * retry; its dead letter is the queue's own record, and the reader keeps answering honest unavailable coverage.
 */
export async function servePinnedTextIndexes(
  queue: QueueService, owner: PinnedTextStore, options: PinnedTextBuildOptions,
): Promise<number> {
  const jobs = await claimPinnedTextIndexes(queue);
  for (const job of jobs) {
    try {
      const result = await buildPinnedTextRevision(owner, job.data, {
        ...options, terminalOnFailure: job.attempt >= job.retries,
      });
      await queue.complete(PINNED_TEXT_QUEUE, job, { result });
      // A pass that yielded stages what it read and asks for the same revision again; the revision's singleton is free
      // once this job is settled, so the next pass continues from the payloads the cache now holds.
      if (result === 'continued') await askPinnedTextIndex(queue, job.data);
    } catch (error) {
      const message = describeReadFailure(error);
      options.log?.(`madarch pinned text: the build of ${job.data.revision.slice(0, 12)} failed: ${message}`);
      await queue.fail(PINNED_TEXT_QUEUE, job, message);
    }
  }
  return jobs.length;
}
