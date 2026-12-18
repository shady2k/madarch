/**
 * The pinned text index's read gate (ADR 0042, "R3 pinned-text index design"): a search resolves the caller's exact pins,
 * the current membership and the policy from the graph's own snapshot, then intersects the sealed publication with
 * exactly that scope — canonical file UID, path and blob — before matching. A publication whose revision this scope no
 * longer names is not served at all, even when a blob hash repeats under another commit or repository name.
 *
 * The read never waits for Git and never claims an absence it could not check: an unbuilt revision answers
 * `unavailable` with `PINNED_TEXT_INDEX_LAGGING` and the build the host should enqueue, a scope without a resolvable pin
 * answers `unavailable` with `PINNED_TEXT_INDEX_UNAVAILABLE`, and a revision that lost a file to a failed read answers
 * `partial` with the terminal reasons its members recorded.
 */
import type { OuterTransaction } from '../history-types.js';
import { pinnedTextIndex, type PinnedTextPublication, type PinnedTextState } from '../adapters/pinned-text-index.js';
import { graphPinnedTextCorpus, type PinnedTextBuildJob, type PinnedTextCorpusSource } from './pinned-text-build.js';
import {
  isPinnedTextFile, pinnedTextExcludedReasons, pinnedTextPinsText, pinnedTextRepositorySnapshot,
  pinnedTextSourceRevision, type PinnedTextPin, type PinnedTextSnapshotFile,
} from './pinned-text-revision.js';

/** The scope one reader searches: the reader population, the product folder and the repositories it may read. */
export interface PinnedTextScope {
  /** The stable name of the reader population (`product:<folder>` or `fill:<folder>`), never a pin set. */
  readonly domain: string;
  /** The product folder and the folder each repository stands in: what the build's plugin read is confined to. */
  readonly product: string;
  readonly roots: Readonly<Record<string, string>>;
  /** The repositories this reader may read, by the graph's own repository name. */
  readonly repositories: readonly string[];
}

/** One source match, as the union in `search_entities` takes it. */
export interface PinnedTextReadMatch {
  readonly uid: string;
  readonly path: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly preview: string;
}

/** What the caller restricted the search to: the kinds it asked for, and the kind whose text the index holds. */
export interface PinnedTextReadOptions {
  /** The caller's kind selection, when it named one: a search that excludes the file kind has no source scope at all. */
  readonly kinds?: readonly string[];
  /** The catalogue's file kind, whose text the pinned index holds. */
  readonly fileKind: string;
  readonly permitsPath?: (path: string) => boolean;
}

/** What a scope's search answers: its honest coverage, its matches and — when unbuilt — the build to ask for. */
export interface PinnedTextReadAnswer {
  readonly coverage: 'complete' | 'partial' | 'unavailable';
  readonly excludedReasons: readonly string[];
  /** Distinct visible source matches in the stated coverage, before paging. */
  readonly total: number;
  readonly matches: readonly PinnedTextReadMatch[];
  /** The build this read could not resolve: the host enqueues it after the read's snapshot, never inside it. */
  readonly build?: PinnedTextBuildJob;
}

/**
 * The snapshot one scope resolves to, before any cache row is read. `stamp` names exactly it — the publication's state
 * and revision — so a continuation can tell that the projection a page was read against has moved.
 */
export interface PinnedTextResolution {
  readonly state: PinnedTextState | 'unavailable';
  readonly publication?: PinnedTextPublication;
  readonly files: readonly PinnedTextSnapshotFile[];
  readonly build?: PinnedTextBuildJob;
  readonly stamp: string;
  readonly incomplete?: boolean;
}

/** How the coverage code names an unresolved revision. */
function stateReason(state: PinnedTextState): string {
  return state === 'ready' ? 'PINNED_TEXT_INDEX_UNAVAILABLE' : 'PINNED_TEXT_INDEX_LAGGING';
}

/**
 * Resolves the scope in the caller's snapshot: the pins its repositories state now, the current eligible membership and
 * the revision of exactly that input. A repository without a pin is a scope whose source text cannot be proven, so the
 * caller of this helper answers `unavailable` rather than an empty corpus.
 */
export async function resolvePinnedText(
  transaction: OuterTransaction, scope: PinnedTextScope, corpus: PinnedTextCorpusSource = graphPinnedTextCorpus,
): Promise<PinnedTextResolution> {
  const held = await corpus(transaction, scope.repositories);
  if (held.pins.some(pin => pin.commit === null)) return { state: 'unavailable', files: [], stamp: 'unavailable' };
  if (held.incomplete === true) return { state: 'unavailable', files: [], stamp: 'unavailable:incomplete', incomplete: true };
  const pins: PinnedTextPin[] = held.pins.map(pin => ({ repository: pin.repository, commit: pin.commit! }));
  const files = pins.flatMap(pin => pinnedTextRepositorySnapshot(pin, held.files.get(pin.repository) ?? [], held.policy.exclusions));
  const pinsText = pinnedTextPinsText(pins);
  const revision = pinnedTextSourceRevision(pins, held.policy.text, files);
  const publication: PinnedTextPublication = { domain: scope.domain, pins: pinsText, sourceRevision: revision };
  const state = await pinnedTextIndex.stateIn(transaction, publication);
  return {
    state,
    publication,
    files,
    ...(state === 'ready' ? {} : {
      build: { domain: scope.domain, pins, pinsText, revision, requestedAt: Date.now(), product: scope.product, roots: scope.roots, files },
    }),
    stamp: `${state}:${revision}`,
  };
}

/**
 * Searches one scope's sealed publication for `needle`, in the caller's snapshot. `limit` is the union's own page bound
 * (the merged search asks for enough rows to fill its page); the answer's `total` is the revision's whole count.
 */
/** Searches one resolved scope: the same answer, for a caller that already resolved the projection for its cursor. */
export async function readResolvedPinnedText(
  transaction: OuterTransaction, resolved: PinnedTextResolution, needle: string, limit: number,
  options?: PinnedTextReadOptions,
): Promise<PinnedTextReadAnswer> {
  // The caller's kind filter decides before anything is matched: a search that names other kinds has an empty, and
  // complete, source scope — it neither matches a file nor asks for a revision to be built.
  if (options !== undefined && options.kinds !== undefined && !options.kinds.includes(options.fileKind)) {
    return { coverage: 'complete', excludedReasons: [], total: 0, matches: [] };
  }
  if (resolved.state === 'unavailable' || resolved.publication === undefined) {
    return { coverage: 'unavailable', excludedReasons: ['PINNED_TEXT_INDEX_UNAVAILABLE'], total: 0, matches: [] };
  }
  const publication = resolved.publication;
  // The plan's own exclusions (policy, binary) and the reasons the sealed revision recorded (over the size bound,
  // unreadable after the last attempt) together are the coverage's honest reasons.
  const files = options?.permitsPath === undefined ? resolved.files : resolved.files.filter(file => options.permitsPath!(file.path));
  const planned = pinnedTextExcludedReasons(files);
  const excludedReasons = [...new Set([...planned, ...(resolved.state === 'ready'
    ? await pinnedTextIndex.memberOmissionsIn(transaction, publication.sourceRevision, options?.permitsPath === undefined ? undefined : files.map(file => file.uid)) : [])])].sort();
  if (resolved.state !== 'ready') {
    return {
      coverage: 'unavailable', excludedReasons: [...new Set([...excludedReasons, stateReason(resolved.state)])].sort(),
      total: 0, matches: [], ...(resolved.build === undefined ? {} : { build: resolved.build }),
    };
  }
  // The reader's own admissible tuples are the statement's own restriction (ADR 0042, read gate): the same UID, path,
  // blob and commit, applied before matching, counting and the page, never as a filter over rows already counted.
  const admissible = files.filter(isPinnedTextFile)
    .map(file => ({ uid: file.uid, path: file.path, blob: file.blob, commit: file.commit }));
  const found = await pinnedTextIndex.searchIn(transaction, publication, needle, limit, admissible);
  return {
    coverage: excludedReasons.includes('PINNED_TEXT_SOURCE_UNAVAILABLE') ? 'partial' : 'complete',
    excludedReasons,
    total: found.total,
    matches: found.matches.map(match => ({
      uid: match.uid, path: match.path, lineStart: match.lineStart, lineEnd: match.lineEnd, preview: match.preview,
    })),
  };
}
