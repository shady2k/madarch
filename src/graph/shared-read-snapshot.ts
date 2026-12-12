import type { DatabaseOwner, OuterTransaction } from '../adapters/database-owner.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { publishedManifestOf } from '../graphql/manifest.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { ReadContext } from './graphql-read.js';
import { readPublishedManifestWithRevision } from './manifest-publication.js';
import { graphReadRevision } from './read-revision.js';
import { countEffectiveKinds } from './records.js';

export type GraphReadOwner = Pick<DatabaseOwner, 'transaction'>;

interface SharedReadSnapshot {
  /** The snapshot's own transaction: a read that resolves a projection (the pinned text index) reads it as one view. */
  readonly transaction: OuterTransaction;
  readonly catalogueRevision: string;
  readonly revision: string;
  readonly at: string;
  readonly manifest: KindsManifest;
  readonly contract: ReturnType<typeof graphContractOf>;
  readonly atTime: (at: string, lang?: string) => ReadContext;
  readonly countKinds: (names: readonly string[], at: string) => Promise<Map<string, number>>;
}

/** Publish only a graph read capability to its adapters. Its lifetime is one snapshot. */
export async function sharedReadSnapshot<T>(
  owner: GraphReadOwner, folder: string, cache: Map<string, KindsManifest>, read: (snapshot: SharedReadSnapshot) => Promise<T>,
): Promise<T | undefined> {
  return await owner.transaction('snapshot', async tx => {
    const publication = await readPublishedManifestWithRevision(tx, {}, cache);
    if (publication === undefined) return undefined;
    const { manifest } = publication;
    const contract = graphContractOf(manifest);
    return await read({
      transaction: tx,
      ...await graphReadRevision(tx, contract),
      catalogueRevision: publication.revision,
      manifest,
      contract,
      atTime: (at, lang) => ReadContext.forDevelopment(tx, manifest, publishedManifestOf(manifest), folder, lang, at),
      countKinds: (names, at) => countEffectiveKinds(tx, names, contract, at),
    });
  });
}
