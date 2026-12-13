/**
 * The files a fill's agent may read through `Query.source` (ALX-2178, section 1; decision 0037): the pinned commit of a
 * repository the product links, read from the Git object store and never from a working copy. The graph names the blob;
 * this reader answers the bytes at that blob, or nothing when the pinned commit no longer holds it, so a moved revision
 * reads as no answer rather than as a file the commit never held.
 *
 * A blob that is no UTF-8 text is answered as binary — no text, the size git holds, the blob's own id — by the same rule
 * the page's blob reader holds, so a fill's agent never receives a replacement-character copy of an image.
 *
 * The product's own checkout is not one of the agent's sources (ALX-1937): its documents are graph content and are read
 * through `graph_text`, and its source code is not handed to a fill at all.
 */
import { sourceRange, sourceTextOf, visibleSourcePath, type SourceRange } from '../knowledge/product-pinned-source.js';
import { byCodePoint } from '../model/order.js';
import { CODE_REPOSITORY_FORM } from '../fill/facts.js';
import { createGitSnapshotSource, type RepositoryPin, type SnapshotReader } from './repository-snapshot.js';
import { resolveFileText } from '../knowledge/file-text-kind.js';
import type { KindsManifest } from '../product/manifest/kinds.js';

/** What the agent's executor reads a file's text through: the pinned blobs of the product's linked repositories. */
export interface AgentSourceReads {
  /** The scope the executor holds a read to: the product itself and the repositories it links. */
  readonly identity: { readonly own: string; readonly linked: readonly string[] };
  readonly snapshots: ReturnType<typeof createGitSnapshotSource>;
  readonly exclusions: readonly string[];
  readonly readText: (ask: { readonly repository: string; readonly path: string; readonly blob: string; readonly moved: boolean; readonly from: number; readonly to?: number; readonly fromColumn?: number }) => Promise<Record<string, unknown> | undefined>;
  readonly readPinnedText: (repository: string, path: string, exclude: readonly string[], range: SourceRange) => Promise<Record<string, unknown> | undefined>;
}

/** A blob that is no UTF-8 text: no text, the bytes as git holds them, and the range the contract answers with. */
function binaryOf(bytes: number, blob: string, range: SourceRange): Record<string, unknown> {
  const { moved, ...rest } = sourceRange(blob, range);
  return { ...rest, text: '', lines: 0, bytes, binary: true, complete: true, next: null, blob, ...(moved ? { moved: true } : {}) };
}

/**
 * One blob's answer: the asked range of its text, or — when its bytes are no UTF-8 text — the fact that it is binary.
 * `blob` is the entry's own id; `range.blob` stays the caller's, because the difference between the two is what tells a
 * caller its range moved.
 */
async function answerOf(reader: SnapshotReader, path: string, blob: string, range: SourceRange): Promise<Record<string, unknown>> {
  const raw = await reader.read(path);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return binaryOf(raw.byteLength, blob, range);
  }
  if (text.includes('\u0000')) return binaryOf(raw.byteLength, blob, range);
  return sourceTextOf(text, range);
}

/**
 * The reads of one fill's agent: the repositories a code reader may see, at their pinned commits. The product's own
 * repository is not among them (ALX-1937): `own` is the empty name, and every pin handed here is a linked repository.
 */
export function agentSourceReads(pins: readonly RepositoryPin[], manifest: KindsManifest): AgentSourceReads {
  const linked = pins.filter((pin) => pin.form === CODE_REPOSITORY_FORM);
  const byId = new Map(linked.map((pin) => [pin.id, pin]));
  const snapshots = createGitSnapshotSource(() => linked);
  const excluded = resolveFileText(manifest).exclusions;
  const readOf = async (repository: string, path: string, blob: string, range: SourceRange): Promise<Record<string, unknown> | undefined> => {
    if (byId.get(repository) === undefined) return undefined;
    if (!visibleSourcePath(path, excluded)) return undefined;
    const reader = await snapshots.open(repository);
    const entry = reader.entry(path);
    if (entry === undefined || entry.form !== 'blob') return undefined;
    if (entry.id !== blob) return undefined;
    return await answerOf(reader, path, entry.id, range);
  };
  return {
    snapshots, exclusions: excluded,
    identity: { own: '', linked: linked.map((pin) => pin.id).sort(byCodePoint) },
    readText: async (ask) => await readOf(ask.repository, ask.path, ask.blob, {
      blob: ask.blob,
      ...(ask.moved ? { moved: true } : {}),
      from: ask.from,
      ...(ask.to === undefined ? {} : { to: ask.to }),
      ...(ask.fromColumn === undefined ? {} : { fromColumn: ask.fromColumn }),
    }),
    readPinnedText: async (repository, path, exclude, range) => {
      if (byId.get(repository) === undefined) return undefined;
      if (!visibleSourcePath(path, [...exclude, ...excluded])) return undefined;
      const reader = await snapshots.open(repository);
      const entry = reader.entry(path);
      if (entry === undefined || entry.form !== 'blob') return undefined;
      // The caller's own blob stays in the range: the answer says `moved` when the tree no longer holds it.
      return await answerOf(reader, path, entry.id, range);
    },
  };
}
