/**
 * The concept id namespaces of the entity catalog (ALX-3995): a canonical concept id begins with a prefix, and the
 * catalog declares what each prefix means and who defines the concepts under it (`catalog.concept-prefixes` with
 * `catalog.concept-authorities`). The registry separates the source of definition — the standard the prefix names — from
 * a kind's supporting `sources`, and the reader refuses a kind whose id begins with a prefix the catalog does not
 * declare. The starter set and the templates it writes are checked against the registry that travels with them.
 *
 * Fixtures only: a small catalog whose registry a test changes one line at a time, and the two starter templates a
 * product is made from. The concepts' IDs were renamed on 2026-12-13 from `practice.*` to `local.*` (ALX-3995): the
 * product card is `local.product` and stays distinct from the graph root `system.product`, and the reviewed old-to-new
 * map is `docs/system/catalog-concept-ids-map.md`.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LineCounter, parseDocument } from 'yaml';
import { parseKinds } from '../src/product/manifest/kinds.js';
import { conceptPrefixOf, readCatalogSchema, type CatalogSchema } from '../src/knowledge/catalog.js';
import { CATALOG_FILES } from '../src/knowledge/catalog-assets.js';
import { lineLocator } from '../src/model/yaml-position.js';
import { createDraft } from '../src/product/draft.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import type { Finding } from '../src/product/manifest/kinds.js';

const FOLDER = mkdtempSync(join(tmpdir(), 'madarch-concept-prefixes-'));
mkdirSync(FOLDER, { recursive: true });

/** A small catalog with a registry: `local` (the product's own), `x` (also the product's own) and `std` (a standard's). */
const SMALL = [
  'catalog:',
  '  subgroup-kind-bound: 12',
  '  attributes: [version]',
  '  origin-marks: [document, conversation, not-implemented]',
  '  extractor-mark: extractor',
  '  template-policies: [page, member, none]',
  '  concept-authorities:',
  '    local: { description: "The product defines its concepts itself.", source-required: false }',
  '    standard: { description: "A standard defines the prefix\'s concepts.", source-required: true }',
  '  concept-prefixes:',
  '    x: { meaning: "The product\'s own widgets.", authority: local, references: ["https://example.test/widgets"] }',
  '    std: { meaning: "A standard\'s concepts.", authority: standard, source: "https://example.test/standard" }',
  '  relations: {}',
  'groups:',
  '  area: { en: Area, ru: Область, short: { en: Area, ru: Область }, open: true }',
  '  area.one: { en: One, ru: Один, short: { en: One, ru: Один }, parent: area }',
  'kinds:',
  '  widget:',
  '    id: "x.widget"',
  '    group: area.one',
  '    definition: "A widget."',
  '    sources: ["https://example.test/widget"]',
  '    acquisition: ["document"]',
  '    relation-constraints: { out: [], in: [] }',
  '    template-policy: none',
  '    labels:',
  '      en: { one: Widget, many: Widgets }',
  '      ru: { one: Виджет, many: Виджеты }',
  '    description:',
  '      en: A widget.',
  '      ru: Виджет.',
  '  gadget:',
  '    id: "std.gadget"',
  '    group: area.one',
  '    definition: "A gadget."',
  '    sources: ["https://example.test/gadget"]',
  '    acquisition: ["conversation"]',
  '    relation-constraints: { out: [], in: [] }',
  '    template-policy: none',
  '    labels:',
  '      en: { one: Gadget, many: Gadgets }',
  '      ru: { one: Приспособление, many: Приспособления }',
  '    description:',
  '      en: A gadget.',
  '      ru: Приспособление.',
  '',
].join('\n');

/** The catalog findings of a manifest: the line and the words of each. A schema the catalog cannot read leaves the
 * manifest without a catalog, and its findings are the manifest's own then. */
function refusals(manifest: string): string[] {
  const read = parseKinds(manifest, 'madarch/catalog.yaml', FOLDER);
  return (read.catalog?.findings ?? read.findings).map((finding) => `${finding.line}: ${finding.message}`);
}

/** The manifest's text with one line replaced, or one written after the line that starts with `after`. */
function replace(manifest: string, before: string, after: string | null): string {
  const lines = manifest.split('\n');
  const at = lines.findIndex((text) => text.startsWith(before));
  if (at < 0) throw new Error(`the fixture manifest holds no line starting ${before}`);
  return after === null ? [...lines.slice(0, at), ...lines.slice(at + 1)].join('\n') : [...lines.slice(0, at), after, ...lines.slice(at + 1)].join('\n');
}

/** The 1-based line of the first line of a manifest that starts with `start`: where a refusal must point. */
function lineOf(manifest: string, start: string): number {
  const at = manifest.split('\n').findIndex((text) => text.startsWith(start));
  if (at < 0) throw new Error(`the fixture manifest holds no line starting ${start}`);
  return at + 1;
}

/** What an iterable of declarations reads to, without the line each stands on: a registry changes lines, never a kind. */
function withoutLines<T extends object>(entries: Iterable<[string, T]>): [string, Record<string, unknown>][] {
  return [...entries].map(([name, declaration]) => [name, Object.fromEntries(Object.entries(declaration).filter(([key]) => key !== 'line'))]);
}

/** The catalog schema of a manifest text, read with the lines of that text, as the reader reads it. */
function readCatalogText(text: string): { schema?: CatalogSchema; findings: Finding[] } {
  const counter = new LineCounter();
  const doc = parseDocument(text, { lineCounter: counter, uniqueKeys: true });
  if (doc.errors.length > 0) throw new Error(`the manifest is not YAML: ${doc.errors[0]!.message}`);
  return readCatalogSchema((doc.toJS() as { catalog: unknown }).catalog, lineLocator(doc, counter), 'madarch/catalog.yaml');
}

const tmp: string[] = [];
const git = gitEnv(SAMPLE_IDENTITY);

/** The products the two starter templates make, read once: their manifests carry the registry the catalog declares. */
function draft(template: string): string {
  const home = mkdtempSync(join(tmpdir(), 'madarch-concept-prefixes-home-'));
  tmp.push(home);
  const made = createDraft({ home, name: template, template, gitEnv: git });
  if (made.outcome !== 'created') throw new Error(`the ${template} product was not made: ${JSON.stringify(made)}`);
  return made.folder;
}

describe('a catalog declares the prefixes of its canonical concept ids', () => {
  test('the registry is read, with each prefix\'s meaning, authority, source of definition and supporting references', () => {
    const read = parseKinds(SMALL, 'madarch/catalog.yaml', FOLDER);
    expect(read.catalog!.findings).toEqual([]);
    expect([...read.catalog!.schema.conceptAuthorities.keys()]).toEqual(['local', 'standard']);
    expect(read.catalog!.schema.conceptAuthorities.get('standard')).toMatchObject({ sourceRequired: true });
    expect(read.catalog!.schema.conceptPrefixes.get('x')).toMatchObject({ meaning: "The product's own widgets.", authority: 'local', references: ['https://example.test/widgets'] });
    expect(read.catalog!.schema.conceptPrefixes.get('x')!.source).toBeUndefined();
    expect(read.catalog!.schema.conceptPrefixes.get('std')).toMatchObject({ authority: 'standard', source: 'https://example.test/standard' });
  });

  test('a kind whose id begins with a prefix the catalog does not declare is refused, naming the prefix', () => {
    const manifest = replace(SMALL, '    id: "x.widget"', '    id: "y.widget"');
    const findings = refusals(manifest);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain('kind "widget": the concept id "y.widget" begins with "y"');
    expect(findings[0]).toContain('"catalog.concept-prefixes" declares no such prefix');
  });

  test('a prefix whose authority names a standard must name that standard, and cannot hide it among supporting references', () => {
    const missingSource = replace(SMALL, '    std: {', '    std: { meaning: "A standard\'s concepts.", authority: standard }');
    expect(refusals(missingSource).join('\n')).toContain('its authority "standard" names the standard that defines its concepts, so the entry names that standard\'s address as source');
    const badReference = replace(SMALL, '    x: {', '    x: { meaning: "The product\'s own widgets.", authority: local, references: ["example.test/widgets"] }');
    expect(refusals(badReference).join('\n')).toContain('references is a list of the addresses that support its concepts without defining them');
    const unknownAuthority = replace(SMALL, '    x: {', '    x: { meaning: "The product\'s own widgets.", authority: ours }');
    expect(refusals(unknownAuthority).join('\n')).toContain('authority names one of the catalog\'s concept authorities (local, standard)');
  });

  test('a field left out is reported at the line of the entry that leaves it out, never the file\'s first line', () => {
    const missingSource = replace(SMALL, '    std: {', '    std: { meaning: "A standard\'s concepts.", authority: standard }');
    expect(refusals(missingSource)).toEqual([
      `${lineOf(missingSource, '    std: {')}: concept prefix "std": its authority "standard" names the standard that defines its concepts, so the entry names that standard's address as source`,
    ]);
    const missingMeaning = replace(SMALL, '    x: {', '    x: { authority: local, references: ["https://example.test/widgets"] }');
    expect(refusals(missingMeaning)).toEqual([
      `${lineOf(missingMeaning, '    x: {')}: concept prefix "x": meaning is a sentence saying what the concepts under this prefix are`,
    ]);
    const missingDescription = replace(SMALL, '    standard: {', '    standard: { source-required: true }');
    expect(refusals(missingDescription)).toEqual([
      `${lineOf(missingDescription, '    standard: {')}: concept authority "standard": description is a sentence saying what a prefix of this authority means for its concepts`,
    ]);
    const missingSourceRequired = replace(SMALL, '    standard: {', '    standard: { description: "A standard defines the prefix\'s concepts." }');
    expect(refusals(missingSourceRequired)).toEqual([
      `${lineOf(missingSourceRequired, '    standard: {')}: concept authority "standard": source-required is true when a prefix of it names the standard that defines its concepts, false when the product defines them itself`,
    ]);
  });

  test('a registry declared and left empty is refused, instead of reading as a decision to check nothing', () => {
    const lines = SMALL.split('\n');
    const start = lines.findIndex((text) => text.startsWith('  concept-prefixes:'));
    const end = lines.findIndex((text) => text.startsWith('  relations: {}'));
    const empty = [...lines.slice(0, start), '  concept-prefixes: {}', ...lines.slice(end)].join('\n');
    expect(refusals(empty)).toEqual([
      `${lineOf(empty, '  concept-prefixes: {}')}: "concept-prefixes" is declared and holds no prefix, and a registry with nothing in it leaves every concept id's prefix unchecked: a catalog that declares no registry leaves the field out`,
    ]);
  });

  test('a prefix that names an authority nobody declares is reported once, however many prefixes name it', () => {
    const twoUnknown = replace(replace(SMALL, '    x: {', '    x: { meaning: "The product\'s own widgets.", authority: ours }'), '    std: {', '    std: { meaning: "A standard\'s concepts.", authority: ours }');
    expect(refusals(twoUnknown)).toEqual([
      `${lineOf(twoUnknown, '    x: {')}: concept prefixes "x", "std": authority names one of the catalog's concept authorities (local, standard), got "ours"`,
    ]);
  });

  test('one unreadable authority is one problem, however many prefixes of the starter catalog name it', () => {
    // The reviewer's reproduction: one defect in the `external` authority used to leave a finding on each of the 63
    // prefixes that name it. The starter catalog's own registry is read, with that one line broken.
    const source = CATALOG_FILES['catalog.yaml']!;
    const clean = readCatalogText(source);
    expect(clean.findings).toEqual([]);
    expect(clean.schema!.conceptPrefixes.size).toBe(67);
    expect([...clean.schema!.conceptPrefixes.values()].filter((entry) => entry.authority === 'external')).toHaveLength(63);
    const lines = source.split('\n');
    const authority = lines.findIndex((text) => text === '    external:');
    const defect = lines.findIndex((text, index) => index > authority && text.trim() === 'source-required: true');
    if (authority < 0 || defect < 0) throw new Error('the starter catalog declares no "external" authority to break');
    lines[defect] = '      source-required: sometimes';
    expect(readCatalogText(lines.join('\n')).findings.map((finding) => `${finding.line}: ${finding.message}`)).toEqual([
      `${defect + 1}: concept authority "external": source-required is true when a prefix of it names the standard that defines its concepts, false when the product defines them itself`,
    ]);
  });

  test('a catalog that declares no registry keeps the reading it had: an existing product manifest is not refused', () => {
    const lines = SMALL.split('\n');
    const start = lines.findIndex((text) => text.startsWith('  concept-authorities:'));
    const end = lines.findIndex((text) => text.startsWith('  relations: {}'));
    const withoutRegistry = [...lines.slice(0, start), ...lines.slice(end)].join('\n');
    const read = parseKinds(withoutRegistry, 'madarch/catalog.yaml', FOLDER);
    expect(read.findings).toEqual([]);
    expect(read.catalog!.findings).toEqual([]);
    expect(read.catalog!.schema.conceptPrefixes.size).toBe(0);
    // The registry declares meaning, never a kind: the same manifest reads to the same kinds either way.
    const withRegistry = parseKinds(SMALL, 'madarch/catalog.yaml', FOLDER);
    expect(withoutLines(read.kinds)).toEqual(withoutLines(withRegistry.kinds));
    expect(withoutLines(read.catalog!.kinds)).toEqual(withoutLines(withRegistry.catalog!.kinds));
  });

  test('two kinds still share no canonical concept id', () => {
    const duplicate = replace(SMALL, '    id: "std.gadget"', '    id: "x.widget"');
    const findings = refusals(duplicate);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain('the concept id "x.widget" is the id of kind "widget", and one concept has one kind');
  });
});

describe('the starter catalog\'s registry is complete', () => {
  test('every canonical concept id of the starter set and its templates begins with a declared prefix, and no prefix is dead', () => {
    for (const template of ['everything', 'extracted-glossary']) {
      const folder = draft(template);
      const read = readKinds(folder);
      expect(read.present).toBe(true);
      if (!read.present) continue;
      expect(read.manifest.findings).toEqual([]);
      const ids = [...read.manifest.catalog!.kinds.values()].map((kind) => kind.id);
      const used = new Set(ids.map(conceptPrefixOf));
      const declared = new Set(read.manifest.catalog!.schema.conceptPrefixes.keys());
      expect(ids.filter((id) => !declared.has(conceptPrefixOf(id)))).toEqual([]);
      expect([...declared].filter((prefix) => !used.has(prefix))).toEqual([]);
      for (const prefix of declared) {
        const entry = read.manifest.catalog!.schema.conceptPrefixes.get(prefix)!;
        const authority = read.manifest.catalog!.schema.conceptAuthorities.get(entry.authority)!;
        expect({ prefix, namesSource: entry.source !== undefined }).toEqual({ prefix, namesSource: authority.sourceRequired });
      }
    }
  });

  test('the product card resolves as local.product, distinct from the graph root system.product', () => {
    const folder = draft('everything');
    const read = readKinds(folder);
    if (!read.present) throw new Error('the starter product has no manifest');
    const catalog = read.manifest.catalog!;
    expect(catalog.kinds.get('product')?.id).toBe('local.product');
    expect([...catalog.kinds.values()].map((kind) => kind.id)).not.toContain('system.product');
    expect(conceptPrefixOf(catalog.kinds.get('product')!.id)).toBe('local');
    // The graph root is the engine's own kind, declared in the manifest contract, never a catalogue concept.
    expect(read.manifest.kinds.has('product')).toBe(true);
  });

  test('the extracted glossary template\'s own declaration uses the same registry', () => {
    const folder = draft('extracted-glossary');
    const read = readKinds(folder);
    if (!read.present) throw new Error('the extracted glossary product has no manifest');
    expect(read.manifest.findings).toEqual([]);
    const term = read.manifest.catalog!.kinds.get('doc.term');
    expect(term?.id).toBe('local.glossary-term');
    expect(read.manifest.catalog!.schema.conceptPrefixes.has(conceptPrefixOf(term!.id))).toBe(true);
  });
});

afterAll(() => {
  for (const folder of tmp.splice(0)) rmSync(folder, { recursive: true, force: true });
  rmSync(FOLDER, { recursive: true, force: true });
});
