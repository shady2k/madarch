/**
 * The identity of one pinned text snapshot (ADR 0042, "R3 pinned-text index design"): the exact pin set, the source
 * policy and the canonical file tuples a publication stands over. A snapshot is immutable — one repository and commit,
 * one canonical path and blob, one policy — so the revision is a digest of exactly those inputs and a publication of it
 * answers that scope and no other. A rebuilt snapshot, a changed pin, a changed path or a changed policy is a new
 * revision; the same inputs name the same revision, which is what makes a rebuild idempotent and a cached payload
 * reusable.
 *
 * Nothing here reads a store or Git: the caller resolves the corpus through the graph's own selectors and hands it back
 * with the pins it was resolved at. The policy text is part of the digest, so a catalogue that excludes another path
 * cannot be served by a publication built before the change.
 */
import { createHash } from 'node:crypto';
import { byCodePoint } from '../model/order.js';
import { visibleSourcePath } from './product-pinned-source.js';
import type { FileTextRole } from './file-text-kind.js';

/** Git's object format for the blobs this cache keys: the repositories madarch reads are sha1 object stores. */
export const PINNED_TEXT_OBJECT_FORMAT = 'sha1';

/** This cache's own text form: bounded UTF-8, compared under the store's Unicode fold. A changed form is a new payload. */
export const PINNED_TEXT_INDEX_FORMAT = 'utf8-folded-v1';

/** The largest blob one snapshot indexes; a larger blob is a terminal `PINNED_TEXT_OVER_LIMIT` omission. */
export const PINNED_TEXT_MAX_BYTES = 1024 * 1024;

/** The reason a member contributes no searchable text: the contract's stable coverage codes. */
export type PinnedTextOmissionCode =
  | 'PINNED_TEXT_BINARY'
  | 'PINNED_TEXT_POLICY_EXCLUDED'
  | 'PINNED_TEXT_OVER_LIMIT'
  | 'PINNED_TEXT_SOURCE_UNAVAILABLE';

/** One repository at the commit its pin names. */
export interface PinnedTextPin {
  readonly repository: string;
  readonly commit: string;
}

/** One indexed file of a snapshot: a verified repository, commit, canonical path and blob. */
export interface PinnedTextFile {
  readonly uid: string;
  readonly repository: string;
  readonly commit: string;
  readonly path: string;
  readonly blob: string;
}

/** One file the scope holds that contributes no text, with the terminal reason it does not. */
export interface PinnedTextExcludedFile {
  readonly uid: string;
  readonly repository: string;
  readonly commit: string;
  readonly path: string;
  readonly omission: PinnedTextOmissionCode;
}

export type PinnedTextSnapshotFile = PinnedTextFile | PinnedTextExcludedFile;

/** Whether a member is a file (it carries a blob) rather than a terminal exclusion. */
export function isPinnedTextFile(file: PinnedTextSnapshotFile): file is PinnedTextFile {
  return 'blob' in file;
}

/** The canonical pin set: one line per repository, in code point order, the text a publication's `pins` column holds. */
export function pinnedTextPinsText(pins: readonly PinnedTextPin[]): string {
  return [...pins]
    .sort((left, right) => byCodePoint(left.repository, right.repository))
    .map(pin => `${pin.repository}@${pin.commit}`)
    .join(',');
}

/** What the catalogue declares about searchable file text, as one deterministic policy text. */
export function pinnedTextPolicy(role: FileTextRole): string {
  return [
    `kind=${role.kind}`, `path=${role.path}`, `blob=${role.blob}`,
    `mode=${role.mode ?? ''}`, `removedAt=${role.removedAt ?? ''}`,
    `max-bytes=${String(PINNED_TEXT_MAX_BYTES)}`, `index-format=${PINNED_TEXT_INDEX_FORMAT}`,
    `exclude=${[...role.exclusions].sort(byCodePoint).join(',')}`,
  ].join('\n');
}

/**
 * The revision one snapshot is: a digest over its pins, its policy and every canonical file tuple, in code point order
 * of the UIDs. The form is versioned (`pinned-text/1`), so a later change of what a revision means is a new revision of
 * every snapshot rather than a silent reinterpretation of a stored one.
 */
export function pinnedTextSourceRevision(
  pins: readonly PinnedTextPin[], policy: string, files: readonly PinnedTextSnapshotFile[],
): string {
  const canonical = JSON.stringify({
    form: 'pinned-text/1',
    pins: [...pins].sort((left, right) => byCodePoint(left.repository, right.repository)).map(pin => [pin.repository, pin.commit]),
    policy,
    files: [...files].sort((left, right) => byCodePoint(left.uid, right.uid)).map(file => [
      file.uid, file.repository, file.commit, file.path,
      isPinnedTextFile(file) ? file.blob : null, isPinnedTextFile(file) ? null : file.omission,
    ]),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** One file of a pinned repository's current tree, as the graph states it (the shape `pinnedTextCorpusIn` answers). */
export interface PinnedTextCandidate {
  readonly uid: string;
  readonly path: string;
  readonly blob: string | null;
  readonly mode: string | null;
  readonly form: 'text' | 'binary' | null;
  /** The blob's size the graph states, or null when it states none: a blob past the bound is excluded unread. */
  readonly bytes: number | null;
  readonly removed: boolean;
}

/**
 * The snapshot of one repository at its pin: every current file the graph holds, minus the ones the corpus never
 * names (a removed file, a link or a submodule's commit, a file the graph names without a blob), and with a terminal
 * reason for the ones the policy or the graph's own form excludes from searchable text. A repository without a pin
 * contributes no files, because a snapshot with no commit cannot prove what its paths held.
 */
export function pinnedTextRepositorySnapshot(
  pin: PinnedTextPin, files: readonly PinnedTextCandidate[], exclusions: readonly string[],
): readonly PinnedTextSnapshotFile[] {
  return files.flatMap((file): readonly PinnedTextSnapshotFile[] => {
    if (file.removed || file.blob === null || file.blob === '' || file.mode === '120000' || file.mode === '160000') return [];
    const head = { uid: file.uid, repository: pin.repository, commit: pin.commit, path: file.path };
    if (!visibleSourcePath(file.path, exclusions)) return [{ ...head, omission: 'PINNED_TEXT_POLICY_EXCLUDED' }];
    if (file.form === 'binary') return [{ ...head, omission: 'PINNED_TEXT_BINARY' }];
    // The size the graph states decides before any read: a blob past the bound is never handed to the plugin, whose own
    // message bound is smaller than such a blob.
    if (file.bytes !== null && file.bytes > PINNED_TEXT_MAX_BYTES) return [{ ...head, omission: 'PINNED_TEXT_OVER_LIMIT' }];
    return [{ ...head, blob: file.blob }];
  });
}

/** The reason codes a snapshot's members carry, in the contract's sorted, deduplicated form. */
export function pinnedTextExcludedReasons(files: readonly PinnedTextSnapshotFile[]): readonly PinnedTextOmissionCode[] {
  return [...new Set(files.flatMap(file => (isPinnedTextFile(file) ? [] : [file.omission])))].sort(byCodePoint);
}
