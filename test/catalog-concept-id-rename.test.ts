/**
 * The rename of ALX-3995 (`practice.*` → `local.*`) moves no graph key. The catalogue published before the rename and
 * the one published after it declare the same vertices with the same keys and the same edges, and the only thing that
 * differs inside a declaration is the concept id's prefix. An entity is keyed by its kind's name and its natural key
 * (`src/graph/manifest-publication.ts`), so instances, pages and history entries do not move with a concept id.
 *
 * The second half reads a product seeded before the rename: its own `madarch/catalog.yaml` declares `practice`, the
 * reader takes the registry from that copy rather than from the engine, and the product still reads with no finding.
 */
import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EdgeDraft, VertexDraft } from '../src/graph/contract.js';
import { validateProductManifests, type ValidatedManifests } from '../src/graph/manifest-publication.js';
import { SYSTEM_VERTEX_DEFINITIONS } from '../src/graph/system-contract.js';
import { createDraft } from '../src/product/draft.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';

const NEW = 'local.';
const OLD = 'practice.';
const NEW_KEY = 'local';
const OLD_KEY = 'practice';

function validated(folder: string): ValidatedManifests {
  const read = validateProductManifests(folder);
  if (!read.ok) throw new Error(read.findings.map(one => `${one.file}:${one.line}: ${one.message}`).join('\n'));
  if (read.value === undefined) throw new Error(`${folder}:1: no manifest`);
  return read.value;
}

/** A product of the `everything` template: its catalogue, its templates and the commit its manifest opinions read. */
function seeded(home: string): string {
  const draft = createDraft({ home, name: 'concept-rename', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
  if (draft.outcome !== 'created') throw new Error(`the fixture product was not made: ${String(draft.outcome)}`);
  return draft.folder;
}

function filesBelow(folder: string): string[] {
  const found: string[] = [];
  const visit = (path: string): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '.git') visit(file);
      } else if (entry.isFile()) found.push(file);
    }
  };
  visit(folder);
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The registry entry the rename moved, as the catalogue writes it: the meaning line names it uniquely. */
const REGISTRY_LOCAL = '    local:\n      meaning: "Concepts the product\'s own catalogue declares';
const REGISTRY_OLD = '    practice:\n      meaning: "Concepts the product\'s own catalogue declares';

/**
 * Rewrite a seeded product back to the state it had before the rename: every `id:` keeps its name and takes the
 * `practice` prefix, and the product's own registry entry is renamed with them. Nothing else in a file is touched.
 */
function toBeforeRename(folder: string): void {
  let ids = 0;
  let registries = 0;
  for (const file of filesBelow(folder)) {
    const text = readFileSync(file, 'utf8');
    const declarations = text.split('\n').map((line) => {
      if (!line.startsWith(`id: ${NEW}`)) return line;
      ids += 1;
      return `id: ${OLD}${line.slice(`id: ${NEW}`.length)}`;
    }).join('\n');
    const registry = declarations.includes(REGISTRY_LOCAL) ? declarations.replace(REGISTRY_LOCAL, REGISTRY_OLD) : declarations;
    if (registry.includes(REGISTRY_OLD)) registries += 1;
    if (registry !== text) writeFileSync(file, registry);
  }
  if (ids === 0 || registries !== 1) throw new Error(`${folder}:1: the fixture rewrote ${String(ids)} ids and ${String(registries)} registries`);
}

/** The same declaration with the concept id's first segment named `local`, and the registry's entry renamed with it. */
function uniform(value: unknown): unknown {
  if (typeof value === 'string') return value === OLD_KEY ? NEW_KEY : value.replaceAll(OLD, NEW);
  if (Array.isArray(value)) return value.map(uniform);
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key === OLD_KEY ? NEW_KEY : key] = uniform(item);
  return out;
}

/** A vertex or an edge without the content snapshot its evidence keys, which any edit of a file renews. */
function published(one: VertexDraft | EdgeDraft): Record<string, unknown> {
  const plain = JSON.parse(JSON.stringify(one)) as Record<string, unknown>;
  delete plain['evidence'];
  return plain;
}

/** A vertex or an edge in the form both catalogues share, so a difference can only come from something else. */
function comparable(one: VertexDraft | EdgeDraft): string {
  const plain = published(one);
  // A declaration reaches the writer as encoded JSON text, so its keys are renamed only once it is parsed.
  const values = plain['values'] as Record<string, unknown> | undefined;
  if (values !== undefined && typeof values['declaration'] === 'string') {
    values['declaration'] = JSON.stringify(uniform(JSON.parse(values['declaration'] as string)));
  }
  return JSON.stringify(uniform(plain));
}

/** The catalogue's aggregate declaration: the one place the published manifest states a concept id and the registry. */
function catalogueOf(vertices: readonly VertexDraft[]): Record<string, unknown> {
  const vertex = vertices.find(one => one.kind === 'manifest.catalogue');
  if (vertex === undefined) throw new Error('the catalogue declares no aggregate vertex');
  return JSON.parse(String((vertex.values as Record<string, unknown>)['declaration'])) as Record<string, unknown>;
}

function conceptIdOf(vertices: readonly VertexDraft[], name: string): unknown {
  const catalog = catalogueOf(vertices)['catalog'] as { kinds: { $map: [string, Record<string, unknown>][] } };
  return catalog.kinds.$map.find(([kind]) => kind === name)?.[1]['id'];
}

function registryPrefixes(vertices: readonly VertexDraft[]): string[] {
  const catalog = catalogueOf(vertices)['catalog'] as { schema: { conceptPrefixes: { $map: [string, unknown][] } } };
  return catalog.schema.conceptPrefixes.$map.map(([prefix]) => prefix);
}

/** The vertices or edges that are not the same on both sides, named by their kind and key so a failure reads. */
function differences(before: readonly (VertexDraft | EdgeDraft)[], after: readonly (VertexDraft | EdgeDraft)[]): string[] {
  if (before.length !== after.length) return [`${String(before.length)} before, ${String(after.length)} after`];
  const found: string[] = [];
  after.forEach((one, index) => {
    if (comparable(one) === comparable(before[index]!)) return;
    const key = (one as VertexDraft).key as Record<string, unknown> | undefined;
    found.push(`${one.kind} ${String(key?.['name'] ?? '')}`);
  });
  return found;
}

test('a catalogue publishes the same vertices and edges before and after the practice-to-local rename', () => {
  const home = mkdtempSync(join(tmpdir(), 'madarch-concept-rename-'));
  try {
    const folder = seeded(home);
    const after = validated(folder);

    toBeforeRename(folder);
    const before = validated(folder);

    // The product still reads, and it reads its own registry rather than one the engine holds.
    expect(before.manifest.findings).toEqual([]);
    expect(before.manifest.catalog!.schema.conceptPrefixes.has('practice')).toBe(true);
    expect(before.manifest.catalog!.schema.conceptPrefixes.has('local')).toBe(false);

    // Every vertex is the same kind, keyed the same way, and no edge moves.
    const identity = (one: VertexDraft): string => JSON.stringify([one.kind, one.key]);
    expect(before.vertices.map(identity)).toEqual(after.vertices.map(identity));
    expect(before.edges.map(one => JSON.stringify([one.kind, one.from, one.to, one.discriminator ?? null])))
      .toEqual(after.edges.map(one => JSON.stringify([one.kind, one.from, one.to, one.discriminator ?? null])));

    // The declarations themselves are the same once the concept id's prefix is named `local` on both sides.
    expect(differences(before.vertices, after.vertices)).toEqual([]);
    expect(differences(before.edges, after.edges)).toEqual([]);
    expect(differences(before.starterValues, after.starterValues)).toEqual([]);

    // That equivalence is not vacuous: without it the two catalogues do differ, in the id's prefix and nowhere else.
    expect(after.vertices.map(one => JSON.stringify(published(one)))).not.toEqual(before.vertices.map(one => JSON.stringify(published(one))));
    expect(conceptIdOf(after.vertices, 'product')).toBe(`${NEW}product`);
    expect(conceptIdOf(before.vertices, 'product')).toBe(`${OLD}product`);
    expect(registryPrefixes(after.vertices)).toContain(NEW_KEY);
    expect(registryPrefixes(after.vertices)).not.toContain(OLD_KEY);
    expect(registryPrefixes(before.vertices)).toContain(OLD_KEY);

    // A content snapshot is keyed by the bytes it holds, so editing the catalogue makes new snapshot keys — the same as
    // any edit of a product file does. That is the evidence of a declaration, not the entity's key.
    expect(before.snapshots.length).toBe(after.snapshots.length);
    expect(after.snapshots.map(one => JSON.stringify(one.key))).not.toEqual(before.snapshots.map(one => JSON.stringify(one.key)));

    // The product card is a catalogue concept; the graph's root is the engine's own kind and stays outside the catalogue.
    const concepts = [...after.manifest.catalog!.kinds.values()].map(kind => kind.id);
    expect(concepts).toContain(`${NEW}product`);
    expect(concepts).not.toContain('system.product');
    expect(SYSTEM_VERTEX_DEFINITIONS.map(kind => kind.name)).toContain('system.product');
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 180_000);
