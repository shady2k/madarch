/**
 * The files a fill's agent may read through `Query.source` (ALX-2178, section 1; decision 0037): the pinned commit of a
 * repository the product links, read from the Git object store and never from a working copy. The graph names the blob;
 * this reader answers the bytes at that blob, or nothing when the pinned commit no longer holds it, so a moved revision
 * reads as no answer rather than as a file the commit never held.
 *
 * The product's own checkout is not one of the agent's sources (ALX-1937): its documents are graph content and are read
 * through `graph_text`, and its source code is not handed to a fill at all.
 */
import { sourceTextOf, visibleSourcePath, type SourceRange } from '../knowledge/product-pinned-source.js';
import { byCodePoint } from '../model/order.js';
import { createGitSnapshotSource, type RepositoryPin } from './repository-snapshot.js';
import { fileTextExclusions } from '../knowledge/file-text-kind.js';
import type { KindsManifest } from '../product/manifest/kinds.js';

/** What the agent's executor reads a file's text through: the pinned blobs of the product's linked repositories. */
export interface AgentSourceReads {
  /** The scope the executor holds a read to: the product itself and the repositories it links. */
  readonly identity: { readonly own: string; readonly linked: readonly string[] };
  readonly readText: (ask: { readonly repository: string; readonly path: string; readonly blob: string; readonly moved: boolean; readonly from: number; readonly to?: number; readonly fromColumn?: number }) => Promise<Record<string, unknown> | undefined>;
  readonly readPinnedText: (repository: string, path: string, exclude: readonly string[], range: SourceRange) => Promise<Record<string, unknown> | undefined>;
}

/**
 * The reads of one fill's agent: the repositories a code reader may see, at their pinned commits. `own` is the product's
 * own repository id, whose checkout is excluded from the agent's sources before this reader is made (ALX-1937); every
 * pin handed here is a repository the agent may read.
 */
export function agentSourceReads(pins: readonly RepositoryPin[], own: string, manifest: KindsManifest): AgentSourceReads {
  const linked = pins;
  const byId = new Map(linked.map((pin) => [pin.id, pin]));
  const snapshots = createGitSnapshotSource(() => linked);
  const excluded = fileTextExclusions(manifest);
  const readOf = async (repository: string, path: string, blob: string, range: SourceRange): Promise<Record<string, unknown> | undefined> => {
    const pin = byId.get(repository);
    if (pin === undefined) return undefined;
    if (!visibleSourcePath(path, excluded)) return undefined;
    const reader = await snapshots.open(repository);
    const entry = reader.entry(path);
    if (entry === undefined || entry.form !== 'blob') return undefined;
    if (entry.id !== blob) return undefined;
    const text = await reader.readText(path);
    return sourceTextOf(text, { ...range, blob });
  };
  return {
    identity: { own, linked: linked.map((pin) => pin.id).sort(byCodePoint) },
    readText: async (ask) => await readOf(ask.repository, ask.path, ask.blob, { blob: ask.blob, from: ask.from, ...(ask.to === undefined ? {} : { to: ask.to }), ...(ask.fromColumn === undefined ? {} : { fromColumn: ask.fromColumn }) }),
    readPinnedText: async (repository, path, exclude, range) => {
      const pin = byId.get(repository);
      if (pin === undefined) return undefined;
      if (!visibleSourcePath(path, exclude)) return undefined;
      const reader = await snapshots.open(repository);
      const entry = reader.entry(path);
      if (entry === undefined || entry.form !== 'blob') return undefined;
      const text = await reader.readText(path);
      return sourceTextOf(text, { ...range, blob: entry.id });
    },
  };
}
