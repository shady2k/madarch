/**
 * The rename of ALX-3995 (`practice.*` → `local.*`) reaches a store that already published the catalogue. A product
 * seeded before the rename publishes its own catalogue; the same files then carry the renamed concept ids and publish
 * again into the same store. Every product instance keeps its kind, its UID and its natural key, and every edge keeps
 * both of its ends: an entity is keyed by its kind's name and its natural key (`src/graph/manifest-publication.ts`),
 * and a concept id is a value inside a declaration, never a key.
 */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { seeded, toAfterRename, toBeforeRename, validated } from './catalog-rename-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';

/**
 * The entities a store holds, as an instance is identified by its kind, its UID and its natural key. A publication that
 * only rewrites the declarations of concepts leaves every row the same; one that changed an instance's identity adds a
 * row or moves a UID, and one that dropped an edge loses it from this list. The engine's own bookkeeping is no product
 * instance — each publication attributes its assertions to a new author — so only kinds outside `system.` are compared.
 */
async function storedIdentity(owner: DatabaseOwner): Promise<{ nodes: string[]; edges: string[] }> {
  return await owner.transaction('snapshot', async (tx) => {
    const nodes = (await tx.query(`SELECT k.name AS kind, n.uid::text AS uid, n.key::text AS key FROM node n JOIN entity k ON k.id = n.entity_id WHERE k.name NOT LIKE 'system.%' ORDER BY k.name, n.id`)).rows as { kind: string; uid: string; key: string }[];
    const edges = (await tx.query(`SELECT k.name AS kind, f.uid::text AS source, t.uid::text AS target, e.discriminator FROM edge e JOIN node f ON f.id = e.from_node JOIN node t ON t.id = e.to_node JOIN entity k ON k.id = e.entity_id WHERE k.name NOT LIKE 'system.%' ORDER BY 1, 2, 3, 4`)).rows as { kind: string; source: string; target: string; discriminator: string }[];
    return {
      nodes: nodes.map((one) => `${one.kind} ${one.uid} ${one.key}`),
      edges: edges.map((one) => `${one.kind} ${one.source} ${one.target} ${one.discriminator}`),
    };
  });
}

test('a store that published the catalogue before the rename keeps every instance and edge across the rename', async () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-concept-rename-store-'));
  let owner: DatabaseOwner | undefined;
  try {
    // The glossary template carries 122 of the concepts the rename moved, so a publication stays one case's work.
    const folder = seeded(home, 'extracted-glossary');
    toBeforeRename(folder);
    const before = validated(folder);
    owner = await createTestDatabaseOwner({ graphContract: withManifestContract(graphContractOf(before.manifest)) });
    await publishValidatedManifests(owner, before);
    const stored = await storedIdentity(owner);
    expect(stored.nodes.length).toBeGreaterThan(0);
    expect(stored.edges.length).toBeGreaterThan(0);

    // The same product, with no file touched other than the concept ids and the registry: this is the rename as it lands.
    toAfterRename(folder);
    const after = validated(folder);
    // A publication renews the content snapshots it carries, so its fingerprint differs and it writes its declarations.
    expect(await publishValidatedManifests(owner, after)).toBeGreaterThan(0);

    expect(await storedIdentity(owner)).toEqual(stored);
  } finally {
    await owner?.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 180_000);
