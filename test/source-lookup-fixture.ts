import { ReadContext } from '../src/graph/graphql-read.js';
import { publishedManifestOf } from '../src/graphql/manifest.js';
import { templatesOf } from '../src/graph/product-templates.js';
import type { OuterTransaction } from '../src/adapters/database-owner.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';

export async function graphFileBlobIn(tx: OuterTransaction, manifest: KindsManifest, repository: string, path: string): Promise<string | null | undefined> {
  const context = new ReadContext(tx, manifest, publishedManifestOf(manifest), '', undefined, '', templatesOf([], new Map()));
  await context.prepareSourceRead();
  const result = await context.fileBlob(repository, path);
  return result === null ? null : result.blob;
}
