/**
 * How one folder is read as a fill's product (madarch-8bdc.2.5): a product's manifest, or a
 * checkout that is no product. One reader, so the fill and every caller that names a
 * repository by the same name agree about it.
 */
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { ProductFileRead } from '../plugin/product-files.js';
import { ID_PATTERN } from '../model/schema.js';
import { MANIFEST_FILE, PRODUCT_SCHEMA_VERSION, readProduct, readProductFrom, type ProductIdentity } from './manifest.js';

/** How one folder is read as a fill's product: a product's manifest, or a checkout that is no product. */
export interface FillFolderIdentity {
  /** The identity the fill names the folder's repository by. */
  readonly identity: ProductIdentity;
  /** True where the folder holds a product manifest; false for a checkout that is no product. */
  readonly product: boolean;
}

/**
 * The id a product's own repository is pinned under.
 *
 * A store names one repository by one id, and two checkouts that share a name are two repositories:
 * a product whose own name is also a connected repository's name pins its own repository
 * `<name>-product`, so both are read and neither is taken for the other. A product that declares no
 * repository of its own name keeps its name.
 *
 * The candidate is `<name>-product`, then `<name>-product-2` and so on while a declared repository
 * already carries that id — a declared repository may be called `sample-product` — and each
 * candidate is checked against the declared names, so the id this function answers is never one of
 * them. The choice is the same for one manifest every time, and the fill, the wiring that resolves
 * and a unit's folder read it from here: one function, one id. A product whose
 * candidates are all declared is refused by name, because pinning two checkouts under one id is
 * what the snapshot reader refuses and a silently chosen id would read the wrong checkout.
 */
export function productRepositoryId(identity: ProductIdentity): string {
  const declared = new Set(identity.repos.map((repo) => repo.name));
  // The display name is the repository's when it can be one; a name with a space (say) is no repository name, and the
  // product's own id stands instead. A declared repository carrying that name takes the `-product` family.
  const own = ID_PATTERN.test(identity.name) ? identity.name : identity.id;
  if (!declared.has(own)) return own;
  const first = `${own}-product`;
  if (!declared.has(first)) return first;
  for (let number = 2; number <= 99; number += 1) {
    const candidate = `${first}-${number}`;
    if (!declared.has(candidate)) return candidate;
  }
  const held = [first, ...Array.from({ length: 98 }, (_, index) => `${first}-${index + 2}`)].filter((id) => declared.has(id));
  throw new Error(`the product ${identity.folder} names itself ${JSON.stringify(identity.name)} and declares ${held.map((id) => JSON.stringify(id)).join(', ')}, so its own repository has no id of its own: rename one of them, and the product's repository is pinned under a name no declared repository carries (src/product/identity.ts)`);
}

/**
 * The identity a fill reads one folder under. A product's is its manifest's, refused with the
 * manifest's own file, line and words. A checkout that holds no manifest is read as the
 * repository it is: its folder's own name is the name its facts stand under, and it declares
 * no code repository — the workflow reader then runs the engine's starter set, which is what a
 * repository without a workflow runs.
 */
export function fillFolderIdentity(folder: string, files?: ProductFileRead): FillFolderIdentity {
  const absolute = resolve(folder);
  if (!(files?.has(MANIFEST_FILE) ?? existsSync(join(absolute, MANIFEST_FILE)))) {
    const name = basename(absolute.replace(/[/\\]+$/u, ''));
    if (!ID_PATTERN.test(name)) {
      throw new Error(`the folder ${absolute} holds no ${MANIFEST_FILE} and is named ${JSON.stringify(name)}, which is no repository name: a name a repository is read under starts with a letter or a digit and carries letters, digits, ".", "_" or "-" (serve a folder whose name is one, src/product/identity.ts)`);
    }
    return { product: false, identity: { folder: absolute, id: name, name, schemaVersion: PRODUCT_SCHEMA_VERSION, skills: {}, repos: [] } };
  }
  const read = files === undefined ? readProduct(absolute) : readProductFrom(absolute, files);
  if (!read.ok) throw new Error(`${read.file}:${read.line}: ${read.message}`);
  // The manifest's name is the product's display name; its repository id is `productRepositoryId`, which falls back
  // to the product's own id when the display name is no repository name (a space, say).
  return { product: true, identity: read.product };
}
