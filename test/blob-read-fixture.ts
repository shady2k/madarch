import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readProduct } from '../src/product/manifest.js';
import { parsePluginLock, PLUGINS_LOCK_FILE } from '../src/plugin/lock.js';
import type { BlobReadOptions } from '../src/plugin/file-reads.js';

/** Supply trusted declarations directly for tests of the reader's path, closure and sandbox checks. */
export function fixtureBlobManifest(folder: string): NonNullable<BlobReadOptions['manifest']> {
  const product = readProduct(folder);
  if (!product.ok) throw new Error(product.file + ':' + product.line + ': ' + product.message);
  const file = join(folder, PLUGINS_LOCK_FILE);
  const lock = parsePluginLock(existsSync(file) ? readFileSync(file, 'utf8') : undefined, file);
  if (!lock.ok) throw new Error(lock.file + ':' + lock.line + ': ' + lock.message);
  return { productIdentity: product.product, pluginLocks: lock.entries };
}
