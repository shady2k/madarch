import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publicationContractOf } from '../src/graph/publication-contract.js';
import { seedStarterSet } from '../src/knowledge/seed.js';
import { byCodePoint } from '../src/model/order.js';
import { starterManifestText } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';

test('whole-catalogue-tree: the engine\'s protected system.product is the root, every other kind is reachable, and dependencies are acyclic', () => {
  const { kinds } = parse(starterManifestText()) as { kinds: Record<string, { 'derives-from'?: string[] }> };
  const roots = Object.keys(kinds).filter(name => (kinds[name]!['derives-from'] ?? []).length === 0).sort();
  expect(roots).toEqual([]);
  const children = new Map([...Object.keys(kinds), 'system.product'].map(name => [name, [] as string[]]));
  for (const [name, kind] of Object.entries(kinds)) for (const parent of kind['derives-from'] ?? []) {
    // A prerequisite is a declared kind or the protected engine root the installed contract carries.
    expect(parent === 'system.product' || kinds[parent] !== undefined).toBe(true);
    children.get(parent)!.push(name);
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (name: string): void => {
    expect(visiting.has(name)).toBe(false);
    if (visited.has(name)) return;
    visiting.add(name);
    for (const child of children.get(name)!) visit(child);
    visiting.delete(name);
    visited.add(name);
  };
  // Check cycles even in disconnected components, then reachability from the engine's root independently.
  for (const name of children.keys()) visit(name);
  visited.clear();
  visit('system.product');
  expect([...visited].sort()).toEqual([...Object.keys(kinds), 'system.product'].sort());
  expect(kinds['product-profile']!['derives-from']).toEqual(['system.product']);
  expect(kinds['code.repository']!['derives-from']).toEqual(['system.product', 'product-profile']);
});

test('the published starter catalogue has one root, including the protected problem kind', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-catalogue-tree-'));
  try {
    seedStarterSet(folder);
    for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'Declare the starter catalogue']]) {
      execFileSync('git', args, { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
    }
    const validation = validateProductManifests(folder);
    if (!validation.ok || validation.value === undefined) throw new Error(JSON.stringify(validation.ok ? 'missing manifest' : validation.findings));
    const publication = validation.value;
    const owner = await createTestDatabaseOwner({ graphContract: publicationContractOf(publication.manifest) });
    try {
      await publishValidatedManifests(owner, publication);
      const result = await executeGraphql(owner, { manifest: publication.manifest, folder }, { query: `{
        catalogueDependencies
        problem: catalogueEntity(name: "system.problem") { derivesFrom { edges { node { name } } } }
        product: catalogueEntity(name: "system.product") { derivedBy(first: 100) { edges { node { name } } } }
      }` });
      expect(result.body.errors).toBeUndefined();
      const { catalogueDependencies, problem, product } = result.body.data as {
        catalogueDependencies: { kinds: { name: string; derivesFrom: { name: string }[] }[] };
        problem: { derivesFrom: { edges: { node: { name: string } }[] } };
        product: { derivedBy: { edges: { node: { name: string } }[] } };
      };
      const dependencies = new Map(catalogueDependencies.kinds.map(({ name, derivesFrom }) => [name, derivesFrom.map((parent) => parent.name)]));
      expect(dependencies.size).toBe(Object.keys(parse(starterManifestText()).kinds).length + 2);
      expect([...dependencies].filter(([, parents]) => parents.length === 0).map(([name]) => name)).toEqual(['system.product']);
      const reached = new Set<string>();
      const visiting = new Set<string>();
      const visit = (name: string): void => {
        if (visiting.has(name)) throw new Error(`Catalogue dependency cycle at ${name}`);
        if (reached.has(name)) return;
        const parents = dependencies.get(name);
        if (parents === undefined) throw new Error(`Missing catalogue prerequisite ${name}`);
        visiting.add(name);
        for (const parent of parents) visit(parent);
        visiting.delete(name);
        reached.add(name);
      };
      for (const name of dependencies.keys()) visit(name);
      expect(problem.derivesFrom.edges.map(({ node }) => node.name)).toEqual(['system.product']);
      const derivedNames = product.derivedBy.edges.map(({ node }) => node.name);
      expect(derivedNames).toEqual(expect.arrayContaining(['product', 'system.problem']));
      expect(derivedNames).toEqual([...derivedNames].sort(byCodePoint));
    } finally { await owner.close(); }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
