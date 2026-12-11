import { join } from 'node:path';
import type { QueueService } from '../fill/queue.js';
import { CODE_REPOSITORY_FORM } from '../fill/facts.js';
import type { GraphReadOwner } from '../graph/shared-read-snapshot.js';
import type { OuterTransaction } from '../history-types.js';
import { byCodePoint } from '../model/order.js';
import { sharedGraphRead } from '../graph/shared-reads.js';
import { snapshotBlobAtPath } from '../plugin/repository-snapshot.js';
import type { ProductIdentity } from '../product/manifest.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { resolveFileText } from './file-text-kind.js';
import { readFileTextByBlob } from './file-texts.js';
import { declarePinnedTextIndexQueue, graphPinnedTextCorpus, requestPinnedTextBuild } from './pinned-text-build.js';
import { readResolvedPinnedText, resolvePinnedText, type PinnedTextResolution } from './pinned-text-read.js';

/** The published product's graph and pinned source text, read through one port. */
export function productGraphRead(input: {
  readonly owner: GraphReadOwner;
  readonly folder: string;
  readonly product: () => ProductIdentity | { message: string };
  readonly fileTextQueue: () => Promise<QueueService>;
  readonly requestMissingIndex?: boolean;
}) {
  const resolutions = new WeakMap<OuterTransaction, Promise<PinnedTextResolution>>();
  const resolveText = (transaction: OuterTransaction, manifest: KindsManifest) => {
    let held = resolutions.get(transaction);
    if (held !== undefined) return held;
    const product = input.product();
    if ('message' in product) throw new Error(`${input.folder}/.madarch/product.yaml:1: the product cannot be read: ${product.message}`);
    held = resolvePinnedText(transaction, {
      domain: `product:${product.folder}`,
      product: product.folder,
      roots: Object.fromEntries(product.repos.map(repo => [repo.name, join(product.folder, 'repos', repo.name)])),
      repositories: product.repos.map(repo => repo.name).sort(byCodePoint),
    }, (tx, repositories) => graphPinnedTextCorpus(tx, repositories, manifest));
    resolutions.set(transaction, held);
    return held;
  };
  return sharedGraphRead({
    owner: input.owner,
    folder: input.folder,
    publishedPins: true,
    sourceTextStamp: async (transaction, manifest) => (await resolveText(transaction, manifest)).stamp,
    sourceText: async ask => await readResolvedPinnedText(ask.transaction, await resolveText(ask.transaction, ask.manifest),
      ask.needle, ask.limit, { kinds: ask.kinds, fileKind: resolveFileText(ask.manifest).kind }),
    ...(input.requestMissingIndex ? { onSourceTextMissing: async build => {
      const queue = await input.fileTextQueue();
      await declarePinnedTextIndexQueue(queue);
      await requestPinnedTextBuild(queue, build);
    } } : {}),
    readPinned: async ask => {
      const product = input.product();
      if (ask.commit === undefined || 'message' in product || !product.repos.some(repo => repo.name === ask.repository)) return undefined;
      const root = join(product.folder, 'repos', ask.repository);
      const blob = await snapshotBlobAtPath({ id: ask.repository, root, form: CODE_REPOSITORY_FORM, commit: ask.commit }, ask.path);
      if (blob !== ask.blob) return undefined;
      const text = await readFileTextByBlob(await input.fileTextQueue(), {
        product: product.folder, repository: ask.repository, root, blob,
        from: ask.from, fromColumn: ask.fromColumn ?? null, to: ask.to ?? null,
      });
      return { ...text, blob };
    },
  });
}
