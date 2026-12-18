/**
 * `madarch catalogue update` (ALX-3472; the review's second finding): a rule the engine's starter catalogue gained
 * reaches a product that already existed only through the product's own `madarch/catalog.yaml`, and the Problems page
 * runs the rules that file declares. The product's own rules stand as written, including disabled rules.
 *
 * The same command carries the concept-id registry (ALX-3997): a product made before the starter set declared
 * `catalog.concept-authorities` and `catalog.concept-prefixes` gains both maps with the starter's own words, and a
 * product that declares either map keeps its own entries and gains only the starter's remaining ones.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isMap, isSeq, parseDocument } from 'yaml';
import { updateProductCatalogue } from '../src/product/manifest.js';
import { CATALOG_FILES } from '../src/knowledge/catalog-assets.js';
import { starterFilesFor } from '../src/knowledge/seed.js';
import { starterTemplateOf } from '../src/knowledge/starter-templates.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { createDraft } from '../src/product/draft.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { publishValidatedManifests, readPublishedManifest, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publicationContractOf } from '../src/graph/publication-contract.js';
import { createTestDatabaseOwner } from './test-database.js';
import { createManifestWatch } from '../src/product/manifest-watch.js';
import { browserFetch, issueCliToken, startBrowserServer } from './browser-session.js';
import { prepareTestProduct } from './prepared-server.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';

const STARTER = CATALOG_FILES['catalog.yaml']!;
const STEP_DECLARATION = 'requirements/statement/use-case-step.yaml';
const CURRENT_STEP = CATALOG_FILES[STEP_DECLARATION]!;
// The former shipped declaration, before person authorship and the local concept id.
const OLD_STEP = readFileSync(new URL('./fixtures/catalogue-update/use-case-step.yaml', import.meta.url), 'utf8');
const BEFORE_AUTHORSHIP = OLD_STEP.replace('id: practice.', 'id: local.').replace('parentKind: doc.use-case', 'parentKind: use-case');
/** The starter catalogue as it stood before this change: the same file without the rule an agent's question needs. */
const OLD_STARTER = STARTER.split('\n').filter(line => !line.trimStart().startsWith('wiki.open-question:')).join('\n');
/**
 * A seeded product's manifest with the registry taken out: the catalogue as it stood before the starter set declared
 * `catalog.concept-authorities` and `catalog.concept-prefixes`, with its kinds and edges as they are.
 */
function withoutRegistry(text: string): string {
  const lines = text.split('\n');
  const start = lines.indexOf('  concept-authorities:');
  const end = lines.indexOf('  relations:', start);
  if (start < 0 || end < 0) throw new Error('the manifest declares no registry to take out');
  return [...lines.slice(0, start), ...lines.slice(end)].join('\n');
}

/** The registry section of the starter catalogue, as that file writes it. */
function starterRegistry(): string {
  const lines = STARTER.split('\n');
  const start = lines.indexOf('  concept-authorities:');
  const end = lines.indexOf('  relations:', start);
  if (start < 0 || end < 0) throw new Error('the starter catalogue declares no registry');
  return lines.slice(start, end).join('\n');
}

/** A manifest's `catalog:` section, keyed by the name the file writes. */
function catalogOf(text: string): Record<string, unknown> {
  return (parseDocument(text).toJS() as { catalog: Record<string, unknown> }).catalog;
}

/** The prefixes a manifest's `catalog.concept-prefixes` declares, in the file's own order. */
function declaredPrefixes(text: string): string[] {
  const map = parseDocument(text).getIn(['catalog', 'concept-prefixes']);
  return isMap(map) ? map.items.map(item => String(item.key)) : [];
}

/** A line of the starter's own long flow rule: one line of 212 characters, and it must stay one line. */
const FLOW_RULE = STARTER.split('\n').find(line => line.trimStart().startsWith('wiki.open-question:'))!;
/** A meaning a product states in its own words, over the eighty characters a default line width folds at. */
const LONG_MEANING =
  'A meaning the product states in its own words, long enough that a line width of eighty characters would fold it onto a second line.';
/** The starter catalogue without the registry, with a prefix and a long flow rule of the product's own. */
const WITH_LONG_LINES = withoutRegistry(STARTER).replace(
  '  relations:',
  `  concept-prefixes:\n    long:\n      meaning: '${LONG_MEANING}'\n      authority: external\n      source: https://example.test/standard\n  relations:`,
);

const homes: string[] = [];
/** The product the `everything` template makes: a product that already existed, with all of its kinds and edges. */
function seededProduct(): string {
  const home = mkdtempSync(join(tmpdir(), 'madarch-catalogue-update-home-'));
  homes.push(home);
  const made = createDraft({ home, name: 'registry-seeded', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
  if (made.outcome !== 'created') throw new Error(`the starter product was not made: ${JSON.stringify(made)}`);
  return made.folder;
}

describe('updating a product catalogue', () => {
  test('migrates unchanged legacy starter kinds and preserves customized kinds', () => {
    const home = mkdtempSync(join(tmpdir(), 'catalogue-legacy-'));
    homes.push(home);
    const kinds = join(home, 'madarch/kinds/work/planning');
    mkdirSync(kinds, { recursive: true });
    writeFileSync(join(home, 'madarch/catalog.yaml'), STARTER!);
    const milestone = CATALOG_FILES['work/planning/milestone.yaml']!.replace('origin: person\n', '');
    const feature = CATALOG_FILES['work/planning/feature.yaml']!.replace('origin: person\n', '') + '\n# product customization\n';
    writeFileSync(join(kinds, 'milestone.yaml'), milestone);
    writeFileSync(join(kinds, 'feature.yaml'), feature);
    expect(updateProductCatalogue({ productFolder: home }).exit).toBe(0);
    expect(readFileSync(join(kinds, 'milestone.yaml'), 'utf8')).toBe(CATALOG_FILES['work/planning/milestone.yaml']!);
    expect(readFileSync(join(kinds, 'feature.yaml'), 'utf8')).toBe(feature);
    expect(updateProductCatalogue({ productFolder: home }).exit).toBe(0);
  });
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'madarch-catalogue-update-'));
    mkdirSync(join(folder, 'madarch'), { recursive: true });
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  test('an existing product whose manifest lacks the rule gains it, and its own rules stay as written', () => {
    // A product made before the rule existed: its own rule, its own formatting, and no agent-question rule.
    const before = OLD_STARTER.replace("    large-file: { predicate: large-file, kind: large-file, sonar: code-smell, severity: minor, section: code, action: task, enabled: true, label: { en: \"Large file\", ru: \"Большой файл\" } }",
      "    large-file: { predicate: large-file, kind: large-file, sonar: code-smell, severity: critical, section: code, action: task, enabled: true, label: { en: \"Large file, as this product says it\", ru: \"Большой файл, как его называет продукт\" } }");
    writeFileSync(join(folder, 'madarch/catalog.yaml'), before);
    expect(before).not.toContain('wiki.open-question');

    const outcome = updateProductCatalogue({ productFolder: folder });
    expect(outcome.exit).toBe(0);
    expect(outcome.prints).toEqual(['madarch/catalog.yaml: declares wiki.open-question now']);

    const after = readFileSync(join(folder, 'madarch/catalog.yaml'), 'utf8');
    // The product's own rule is the product's: its severity and its words are not the starter's.
    expect(after).toContain('severity: critical');
    expect(after).toContain('Large file, as this product says it');
    expect(after).toContain('wiki.open-question');
    // The rule the listing needs is declared with the section and the kind the page reads it by.
    expect(after).toMatch(/wiki\.open-question: \{ predicate: wiki, kind: open-question, sonar: code-smell, severity: major, section: wiki, action: task/);

    // A second run has nothing to write and says so.
    const again = updateProductCatalogue({ productFolder: folder });
    expect(again).toMatchObject({ exit: 0, prints: ['madarch/catalog.yaml: every starter rule is declared; nothing changed'] });
    expect(readFileSync(join(folder, 'madarch/catalog.yaml'), 'utf8')).toBe(after);
  });

  test('a rule the product switched off is declared, so the update leaves it switched off', () => {
    const before = OLD_STARTER.replace(/^    wiki\.correction: .*$/m, '    wiki.correction: { predicate: wiki, kind: correction, sonar: bug, severity: major, section: wiki, action: task, enabled: false, label: { en: "Correction", ru: "Исправление" } }');
    writeFileSync(join(folder, 'madarch/catalog.yaml'), before);
    expect(before).toContain('enabled: false');
    updateProductCatalogue({ productFolder: folder });
    expect(readFileSync(join(folder, 'madarch/catalog.yaml'), 'utf8')).toContain('    wiki.correction: { predicate: wiki, kind: correction, sonar: bug, severity: major, section: wiki, action: task, enabled: false');
  });

  test('a product made before the registry gains both maps, and its concept ids then read clean', () => {
    const product = seededProduct();
    const manifest = join(product, 'madarch/catalog.yaml');
    const before = withoutRegistry(readFileSync(manifest, 'utf8'));
    expect(parseDocument(before).getIn(['catalog', 'concept-authorities'])).toBeUndefined();
    expect(parseDocument(before).getIn(['catalog', 'concept-prefixes'])).toBeUndefined();
    writeFileSync(manifest, before);

    const outcome = updateProductCatalogue({ productFolder: product });
    expect(outcome.exit).toBe(0);
    expect(outcome.prints).toEqual([
      'madarch/catalog.yaml: declares concept-authorities now',
      'madarch/catalog.yaml: declares concept-prefixes now',
    ]);

    const after = readFileSync(manifest, 'utf8');
    // Both maps arrive exactly as the starter writes them, byte for byte: its authorities first, then its prefixes.
    expect(after).toContain(starterRegistry());
    expect(after.indexOf('  concept-authorities:')).toBeLessThan(after.indexOf('  concept-prefixes:'));
    // The registry is the starter's whole set, and the product's other declarations are the product's own.
    expect(declaredPrefixes(after)).toHaveLength(67);
    expect(after).toContain('    large-file:\n      predicate: large-file');

    // The reader the registry turns on takes the written file: no entry is refused, no kind's prefix is undeclared.
    const read = readKinds(product);
    if (!read.present) throw new Error('the updated product has no manifest');
    expect(read.manifest.findings).toEqual([]);
    expect(read.manifest.catalog!.findings).toEqual([]);
    expect(read.manifest.catalog!.schema.conceptAuthorities.size).toBe(3);
    expect(read.manifest.catalog!.schema.conceptPrefixes.size).toBe(67);
  });

  test('a prefix the product declares keeps its own wording and only the starter\'s remaining prefixes are added', () => {
    const product = seededProduct();
    const manifest = join(product, 'madarch/catalog.yaml');
    const own = [
      '    c4:',
      '      meaning: "The C4 model, as this product reads it."',
      '      authority: external',
      '      source: "https://c4model.com/"',
    ].join('\n');
    // A product that wrote a prefix of its own before its manifest declared a registry: the map stands, word for word.
    const before = withoutRegistry(readFileSync(manifest, 'utf8'))
      .replace('  relations:', `  concept-prefixes:\n${own}\n  relations:`);
    writeFileSync(manifest, before);

    const outcome = updateProductCatalogue({ productFolder: product });
    expect(outcome.exit).toBe(0);
    expect(outcome.prints).toEqual([
      'madarch/catalog.yaml: declares concept-authorities now',
      'madarch/catalog.yaml: declares concept-prefixes now',
    ]);

    const after = readFileSync(manifest, 'utf8');
    // The prefix the product wrote stands word for word; the starter's entry of the same name does not replace it.
    expect(after).toContain('    c4:\n      meaning: "The C4 model, as this product reads it."');
    expect(after).not.toContain('The elements of the C4 model\'s abstractions and deployment diagrams.');
    // The starter's remaining prefixes arrive beside it, and the map holds each prefix once.
    expect((catalogOf(after)['concept-prefixes'] as Record<string, unknown>).act).toEqual({
      meaning: 'Accessibility rules as the W3C ACT Rules Format states them.',
      authority: 'external',
      source: 'https://www.w3.org/TR/act-rules-format/',
    });
    expect(declaredPrefixes(after)).toHaveLength(67);
    expect(new Set(declaredPrefixes(after)).size).toBe(67);
    expect(declaredPrefixes(after)[0]).toBe('c4');
    const read = readKinds(product);
    if (!read.present) throw new Error('the updated product has no manifest');
    expect(read.manifest.findings).toEqual([]);
    expect(read.manifest.catalog!.findings).toEqual([]);
  });

  test('a registry-only update keeps the long flow rule and the long quoted meaning the product holds on one line', () => {
    const path = join(folder, 'madarch/catalog.yaml');
    writeFileSync(path, WITH_LONG_LINES);

    const outcome = updateProductCatalogue({ productFolder: folder });
    expect(outcome.exit).toBe(0);
    expect(outcome.prints).toEqual([
      'madarch/catalog.yaml: declares concept-authorities now',
      'madarch/catalog.yaml: declares concept-prefixes now',
    ]);

    const after = readFileSync(path, 'utf8');
    // Every rule is declared, so nothing is written at a width that would fold what the product holds.
    expect(after).toContain(FLOW_RULE);
    expect(after).toContain(`      meaning: '${LONG_MEANING}'`);
    // The prefix the product declared stands first, and the starter's 67 arrive beside it in the starter's order.
    expect(declaredPrefixes(after)[0]).toBe('long');
    expect(declaredPrefixes(after).slice(1)).toEqual(Object.keys(catalogOf(STARTER)['concept-prefixes'] as object));
  });

  test('a catalog section the product writes as anything but a map is left alone instead of throwing', () => {
    const path = join(folder, 'madarch/catalog.yaml');
    writeFileSync(path, 'catalog: []\n');

    const outcome = updateProductCatalogue({ productFolder: folder });
    expect(outcome.exit).toBe(0);
    const after = readFileSync(path, 'utf8');
    // There is no path to set inside a sequence, so the registry stays out and the rules are written beside it.
    expect(after).toContain('catalog: []');
    expect(after).not.toContain('concept-authorities');
    expect(after).toContain('    large-file: { predicate: large-file');
    expect(outcome.prints).toContain('madarch/catalog.yaml: declares large-file now');
  });

  test('a second run writes nothing and leaves the file byte-identical', () => {
    const product = seededProduct();
    const manifest = join(product, 'madarch/catalog.yaml');
    writeFileSync(manifest, withoutRegistry(readFileSync(manifest, 'utf8')));
    updateProductCatalogue({ productFolder: product });
    const once = readFileSync(manifest, 'utf8');

    const again = updateProductCatalogue({ productFolder: product });
    expect(again).toMatchObject({ exit: 0, prints: ['madarch/catalog.yaml: every starter rule is declared; nothing changed'] });
    expect(readFileSync(manifest, 'utf8')).toBe(once);
  });

  test('a product seeded from the current starter set already declares the registry, so the update is a no-op', () => {
    const product = seededProduct();
    const manifest = join(product, 'madarch/catalog.yaml');
    const before = readFileSync(manifest, 'utf8');
    // The seeded manifest already carries the registry the reader checks its concept ids against.
    expect(declaredPrefixes(before)).toHaveLength(67);

    const outcome = updateProductCatalogue({ productFolder: product });
    expect(outcome).toMatchObject({ exit: 0, prints: ['madarch/catalog.yaml: every starter rule is declared; nothing changed'] });
    expect(readFileSync(manifest, 'utf8')).toBe(before);
  });

  test('a product with no manifest is refused with its path, and nothing is written', () => {
    const outcome = updateProductCatalogue({ productFolder: folder });
    expect(outcome.exit).toBe(2);
    expect(outcome.errors[0]).toContain('madarch/catalog.yaml');
  });

  test('the server publishes an upgraded kind in a legacy catalogue without migrating its registry', async () => {
    const home = join(folder, 'products');
    const made = createDraft({ home, name: 'legacy', template: 'none', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (made.outcome !== 'created') throw new Error(JSON.stringify(made));
    const product = made.folder;
    const template = { ...starterTemplateOf('everything')!, kinds: ['doc.use-case', 'use-case-step'] };
    for (const file of starterFilesFor(template)) {
      if (file.path !== 'madarch/catalog.yaml' && !file.path.startsWith('madarch/kinds/')) continue;
      const path = join(product, file.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.content);
    }
    const step = join(product, 'madarch/kinds', STEP_DECLARATION);
    const catalog = join(product, 'madarch/catalog.yaml');
    const metadata = withoutRegistry(readFileSync(catalog, 'utf8'));
    const otherKind = join(product, 'madarch/kinds/requirements/statement/doc.use-case.yaml');
    const legacyOtherKind = readFileSync(otherKind, 'utf8').replace('id: local.', 'id: practice.');
    writeFileSync(otherKind, legacyOtherKind);
    writeFileSync(catalog, metadata);
    writeFileSync(step, OLD_STEP);
    const before = validateProductManifests(product);
    if (!before.ok || before.value === undefined) throw new Error(JSON.stringify(before));
    const owner = await createTestDatabaseOwner({ graphContract: publicationContractOf(before.value.manifest) });
    const published = Promise.withResolvers<void>();
    let watch: ReturnType<typeof createManifestWatch> | undefined;
    try {
      await publishValidatedManifests(owner, before.value);
      const publishedStep = async () => (await readPublishedManifest(owner))?.kinds.get('use-case-step');
      expect(await publishedStep()).toBeDefined();
      expect((await publishedStep())?.origin).not.toBe('person');
      watch = createManifestWatch([product], async validated => {
        await publishValidatedManifests(owner, validated);
        published.resolve();
      }, line => published.reject(new Error(line)));

      const entry = process.env.MADARCH_TEST_RELEASE_BINARY === undefined
        ? [process.execPath, 'scripts/madarch.ts'] : [process.env.MADARCH_TEST_RELEASE_BINARY];
      const outcome = Bun.spawnSync([...entry, 'catalogue', 'update', '--product', product, '--kinds-only']);
      expect(outcome.exitCode, outcome.stderr.toString()).toBe(0);
      expect(outcome.stdout.toString()).toContain(step);
      expect(readFileSync(step, 'utf8')).toBe(CURRENT_STEP);
      expect(readFileSync(catalog, 'utf8')).toBe(metadata);
      expect(readFileSync(otherKind, 'utf8')).toBe(legacyOtherKind);
      await published.promise;
      expect((await publishedStep())?.origin).toBe('person');
      expect(updateProductCatalogue({ productFolder: product, kindsOnly: true }).prints).toEqual([
        'Starter kind declarations: nothing changed',
      ]);
    } finally {
      watch?.stop();
      await owner.close();
    }
  });

  test('updates a known kind when catalogue metadata already declares all starter entries', () => {
    const step = join(folder, 'madarch/kinds', STEP_DECLARATION);
    writeFileSync(join(folder, 'madarch/catalog.yaml'), STARTER);
    mkdirSync(join(folder, 'madarch/kinds/requirements/statement'), { recursive: true });
    writeFileSync(step, BEFORE_AUTHORSHIP);

    const outcome = updateProductCatalogue({ productFolder: folder });
    expect(outcome).toMatchObject({ exit: 0, errors: [] });
    expect(outcome.prints.join('\n')).toContain(step);
    expect(readFileSync(step, 'utf8')).toBe(CURRENT_STEP);
  });

  test('reports a customized declaration and does not recreate one removed from the product', () => {
    const product = folder;
    const step = join(product, 'madarch/kinds', STEP_DECLARATION);
    writeFileSync(join(product, 'madarch/catalog.yaml'), STARTER);
    mkdirSync(join(product, 'madarch/kinds/requirements/statement'), { recursive: true });
    const edited = OLD_STEP + '# Project-specific declaration\n';
    writeFileSync(step, edited);

    const outcome = updateProductCatalogue({ productFolder: product });
    expect(outcome.exit).toBe(0);
    expect(outcome.prints.join('\n')).toContain(step + ':1: skipped');
    expect(readFileSync(step, 'utf8')).toBe(edited);

    rmSync(step);
    expect(updateProductCatalogue({ productFolder: product }).exit).toBe(0);
    expect(existsSync(step)).toBe(false);
  });

  test('leaves a linked declaration directory and its target alone', () => {
    const product = folder;
    const directory = join(product, 'madarch/kinds/requirements/statement');
    writeFileSync(join(product, 'madarch/catalog.yaml'), STARTER);
    mkdirSync(join(product, 'madarch/kinds/requirements'), { recursive: true });
    const target = join(folder, 'external');
    mkdirSync(target);
    const file = join(target, 'use-case-step.yaml');
    writeFileSync(file, OLD_STEP);
    symlinkSync(target, directory, 'dir');

    const outcome = updateProductCatalogue({ productFolder: product });
    expect(outcome.exit).toBe(0);
    expect(outcome.prints.join('\n')).toContain(join(product, 'madarch/kinds', STEP_DECLARATION) + ':1: skipped');
    expect(readFileSync(file, 'utf8')).toBe(OLD_STEP);
  });

  const dec5Fixture = (name: string) =>
    readFileSync(new URL(`./fixtures/catalogue-update/dec5-planning/${name}.yaml`, import.meta.url), 'utf8');

  const PLANNING_KINDS = ['epic', 'feature', 'milestone', 'stage'] as const;
  const PLANNING_RELATIONS_TO_STRIP = [
    'blocks', 'work-executor', 'work-order-exception-task', 'work-reservation-member', 'work-reservation-root',
  ] as const;
  const PLANNING_EDGES_TO_STRIP = new Set(['parent', 'blocks', 'appliesTo', 'work-executor']);

  function stripDec5PlanningMetadata(catalogText: string): string {
    const doc = parseDocument(withoutRegistry(catalogText));
    doc.deleteIn(['problems', 'rules', 'wiki.open-question']);
    for (const rel of PLANNING_RELATIONS_TO_STRIP) doc.deleteIn(['catalog', 'relations', rel]);
    doc.deleteIn(['semantic-bindings', 'work-comment']);
    doc.deleteIn(['semantic-bindings', 'work-queue']);
    const edges = doc.get('edges', true);
    if (isSeq(edges)) {
      edges.items = edges.items.filter((item: unknown) => {
        if (!isMap(item)) return true;
        return !PLANNING_EDGES_TO_STRIP.has(String(item.get('name')));
      });
    }
    return doc.toString({ lineWidth: 0 });
  }

  function createDec5PlanningProduct(planningKinds: readonly ('epic' | 'feature' | 'milestone' | 'stage')[] = PLANNING_KINDS, workSupport = false): string {
    const home = mkdtempSync(join(tmpdir(), 'madarch-dec5-planning-'));
    homes.push(home);
    const made = createDraft({ home, name: 'dec5-legacy', template: 'none', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (made.outcome !== 'created') throw new Error(JSON.stringify(made));
    const product = made.folder;
    const template = {
      ...starterTemplateOf('everything')!,
      id: 'dec5-planning-test',
      kinds: [...planningKinds, 'task', 'comment', 'person', ...(workSupport ? ['work-reservation', 'work-order-exception'] : [])],
    };
    for (const file of starterFilesFor(template)) {
      if (file.path !== 'madarch/catalog.yaml' && !file.path.startsWith('madarch/kinds/')) continue;
      const dest = join(product, file.path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, file.content);
    }
    writeFileSync(join(product, 'madarch/catalog.yaml'), stripDec5PlanningMetadata(readFileSync(join(product, 'madarch/catalog.yaml'), 'utf8')));
    for (const kind of planningKinds) {
      writeFileSync(join(product, `madarch/kinds/work/planning/${kind}.yaml`), dec5Fixture(kind));
    }
    return product;
  }

  function decemberQueueFixture() {
    const product = seededProduct();
    const removed = [
      'data/storage/code.trigger.yaml',
      'work/execution/native-task.yaml',
      'work/execution/work-order-exception.yaml',
      'work/execution/work-reservation.yaml',
    ];
    const absent = new Set(removed.map(path => path.split('/').at(-1)!.slice(0, -5)));
    for (const path of removed) rmSync(join(product, 'madarch/kinds', path));
    const catalog = join(product, 'madarch/catalog.yaml');
    const task = join(product, 'madarch/kinds/work/execution/task.yaml');
    const reservation = join(product, 'madarch/kinds/work/execution/work-reservation.yaml');
    const exception = join(product, 'madarch/kinds/work/execution/work-order-exception.yaml');
    const doc = parseDocument(withoutRegistry(readFileSync(catalog, 'utf8')));
    const roles = doc.get('semantic-bindings', true);
    const edges = doc.get('edges', true);
    if (!isMap(roles) || !isSeq(edges)) throw new Error('The starter fixture has no bindings or edges');
    roles.items = roles.items.filter(({ key, value }) =>
      !['work-queue', 'work-queue-group'].includes(String(key)) &&
      !(isMap(value) && absent.has(String(value.get('kind')))));
    edges.items = edges.items.filter(edge => {
      if (!isMap(edge)) return true;
      for (const side of ['from', 'to']) {
        const endpoints = edge.get(side, true);
        if (!isSeq(endpoints)) continue;
        endpoints.items = endpoints.items.filter(kind => !absent.has(String(kind)));
        if (endpoints.items.length === 0) return false;
      }
      return true;
    });
    doc.deleteIn(['mapping', 'beads']);
    writeFileSync(catalog, doc.toString({ lineWidth: 0 }));
    writeFileSync(task, dec5Fixture('task'));
    return { product, catalog, task, reservation, exception };
  }

  test('a December starter with a conflicting queue declaration is left intact', () => {
    const { product, catalog, task, reservation, exception } = decemberQueueFixture();
    const original = readFileSync(catalog, 'utf8');
    const collision = CATALOG_FILES['work/execution/work-reservation.yaml']! + '\n# Local declaration\n';
    writeFileSync(reservation, collision);
    const result = updateProductCatalogue({ productFolder: product });
    expect(result.exit).toBe(1);
    expect(result.errors).toContain(`${reservation}:1: the December queue upgrade conflicts with an existing declaration`);
    expect(readFileSync(catalog, 'utf8')).toBe(original);
    expect(readFileSync(task, 'utf8')).toBe(dec5Fixture('task'));
    expect(readFileSync(reservation, 'utf8')).toBe(collision);
    expect(existsSync(exception)).toBe(false);
  });

  test('migrates the December queue once, including empty YAML sections, and respects a later deletion and edit', () => {
    const { product, catalog, task, reservation, exception } = decemberQueueFixture();
    const doc = parseDocument(readFileSync(catalog, 'utf8'));
    doc.set('values', null);
    doc.set('semantic-bindings', null);
    writeFileSync(catalog, doc.toString({ lineWidth: 0 }));
    const epic = join(product, 'madarch/kinds/work/planning/epic.yaml');
    const local = dec5Fixture('epic') + '\n# Local planning declaration\n';
    writeFileSync(epic, local);

    const update = () => updateProductCatalogue({ productFolder: product });
    const first = update();
    expect(first.errors).toEqual([]);
    expect(first.exit).toBe(0);
    expect(readFileSync(epic, 'utf8')).toBe(local);
    const taskText = readFileSync(task, 'utf8');
    expect(parseDocument(taskText).get('id')).toBe('practice.product-task');
    expect(taskText).toContain('transitions:');
    expect(existsSync(reservation)).toBe(true);
    expect(existsSync(exception)).toBe(true);
    const migrated = parseDocument(readFileSync(catalog, 'utf8'));
    for (const role of ['work-queue', 'work-queue-group', 'subtree-hold', 'priority-waiver']) {
      expect(migrated.hasIn(['semantic-bindings', role])).toBe(true);
    }
    expect(migrated.hasIn(['values', 'priority'])).toBe(true);
    const inode = statSync(catalog).ino;
    expect(update().exit).toBe(0);
    expect(statSync(catalog).ino).toBe(inode);

    rmSync(reservation);
    migrated.deleteIn(['semantic-bindings', 'subtree-hold']);
    writeFileSync(catalog, migrated.toString({ lineWidth: 0 }));
    const localTask = taskText + '\n# Local task declaration\n';
    writeFileSync(task, localTask);
    expect(update().exit).toBe(0);
    expect(existsSync(reservation)).toBe(false);
    expect(readFileSync(task, 'utf8')).toBe(localTask);
  });

  test('skips a legacy queue when the December inventory cannot be verified', () => {
    const { product, task, reservation, exception } = decemberQueueFixture();
    rmSync(join(product, 'madarch/kinds/work/planning/epic.yaml'));
    const result = updateProductCatalogue({ productFolder: product });
    expect(result.exit).toBe(0);
    expect(result.prints.join('\n')).toContain('skipped December queue upgrade: the starter declaration inventory does not match');
    expect(readFileSync(task, 'utf8')).toBe(dec5Fixture('task'));
    expect(existsSync(reservation)).toBe(false);
    expect(existsSync(exception)).toBe(false);
  });

  test('refuses incompatible December queue metadata without writing dependencies', () => {
    const { product, catalog, task, reservation, exception } = decemberQueueFixture();
    const doc = parseDocument(readFileSync(catalog, 'utf8'));
    for (const section of ['values', 'semantic-bindings']) {
      const invalid = doc.clone();
      invalid.set(section, []);
      const before = invalid.toString({ lineWidth: 0 });
      writeFileSync(catalog, before);
      const result = updateProductCatalogue({ productFolder: product });
      expect(result.exit).toBe(1);
      expect(result.errors).toEqual([`${catalog}:1: the December queue upgrade requires ${section} to be a YAML mapping`]);
      expect(readFileSync(catalog, 'utf8')).toBe(before);
    }
    expect(readFileSync(task, 'utf8')).toBe(dec5Fixture('task'));
    expect(existsSync(reservation)).toBe(false);
    expect(existsSync(exception)).toBe(false);
  });

  test('refuses a conflicting December role or a locally changed predecessor task', () => {
    const { product, catalog, task, reservation, exception } = decemberQueueFixture();
    const before = readFileSync(catalog, 'utf8');
    const conflict = parseDocument(before);
    conflict.setIn(['semantic-bindings', 'work-queue'], { kind: 'feature', fields: {} });
    const conflicted = conflict.toString({ lineWidth: 0 });
    writeFileSync(catalog, conflicted);
    expect(updateProductCatalogue({ productFolder: product }).errors).toEqual([
      `${catalog}:1: the December queue upgrade conflicts with semantic-bindings.work-queue`,
    ]);
    expect(readFileSync(catalog, 'utf8')).toBe(conflicted);
    expect(readFileSync(task, 'utf8')).toBe(dec5Fixture('task'));
    writeFileSync(catalog, before);
    const local = dec5Fixture('task') + '\n# Local task declaration\n';
    writeFileSync(task, local);
    expect(updateProductCatalogue({ productFolder: product }).errors).toEqual([
      `${task}:1: the December queue upgrade requires the unchanged starter task declaration`,
    ]);
    expect(readFileSync(catalog, 'utf8')).toBe(before);
    expect(readFileSync(task, 'utf8')).toBe(local);
    expect(existsSync(reservation)).toBe(false);
    expect(existsSync(exception)).toBe(false);
  });

  test('does not restore a queue declaration deleted from the current starter', () => {
    const product = seededProduct();
    const catalog = join(product, 'madarch/catalog.yaml');
    const path = join(product, 'madarch/kinds/work/execution/work-reservation.yaml');
    const doc = parseDocument(readFileSync(catalog, 'utf8'));
    doc.deleteIn(['semantic-bindings', 'subtree-hold']);
    const before = doc.toString({ lineWidth: 0 });
    writeFileSync(catalog, before);
    rmSync(path);
    const result = updateProductCatalogue({ productFolder: product });
    expect(result.errors).toEqual([]);
    expect(result.exit).toBe(0);
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(catalog, 'utf8')).toBe(before);
  });

  test('rolls back a December queue upgrade when the reservation file appears during publication', () => {
    const { product, catalog, task, reservation, exception } = decemberQueueFixture();
    const before = readFileSync(catalog, 'utf8');
    const script = `
      import { mock } from 'bun:test';
      import * as fs from 'node:fs';
      const actual = { ...fs };
      const [folder, reservation] = process.argv.slice(1);
      mock.module('node:fs', () => ({
        ...actual,
        linkSync(source, target) {
          if (target === reservation) actual.writeFileSync(target, '# Concurrent declaration\\n', { flag: 'wx' });
          return actual.linkSync(source, target);
        },
      }));
      const { updateProductCatalogue } = await import('./src/product/manifest.js');
      console.log(JSON.stringify(updateProductCatalogue({ productFolder: folder })));
    `;
    const run = Bun.spawnSync([process.execPath, '-e', script, product, reservation], { cwd: process.cwd() });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const result = JSON.parse(run.stdout.toString()) as { exit: number; errors: string[] };
    expect(result.exit).toBe(1);
    expect(result.errors.join('\n')).toContain(`${reservation}:1: could not publish the December queue upgrade`);
    expect(readFileSync(catalog, 'utf8')).toBe(before);
    expect(readFileSync(task, 'utf8')).toBe(dec5Fixture('task'));
    expect(readFileSync(reservation, 'utf8')).toBe('# Concurrent declaration\n');
    expect(existsSync(exception)).toBe(false);
  });

  test('updated Dec 5 catalogue serves the work list', async () => {
    const product = createDec5PlanningProduct(PLANNING_KINDS, true);
    const catalog = join(product, 'madarch/catalog.yaml');
    const roles = () => Object.keys((parseDocument(readFileSync(catalog, 'utf8')).toJS() as { 'semantic-bindings': Record<string, unknown> })['semantic-bindings']).sort();
    expect(roles()).not.toContain('work-queue');
    expect(roles()).not.toContain('work-comment');
    expect(updateProductCatalogue({ productFolder: product }).exit).toBe(0);
    const home = dirname(product);
    const prepare = await prepareTestProduct(product, home);
    const owner = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(product, knowledgeRootOf(home))), connectOnly: true });
    const validated = validateProductManifests(product);
    if (!validated.ok || validated.value === undefined) throw new Error(JSON.stringify(validated));
    await publishValidatedManifests(owner, validated.value);
    await owner.close();
    const app = join(home, 'app-test'); mkdirSync(app); writeFileSync(join(app, 'index.html'), '<!doctype html>');
    const server = await startBrowserServer({ productHome: home, appFolder: app, knowledgeRoot: knowledgeRootOf(home), port: 0, env: gitEnv(SAMPLE_IDENTITY), fillProcess: false, log: () => {} });
    try {
      const base = `${server.url}/products/dec5-legacy`;
      const create = async (kind: string, values: Record<string, string>, links: object[] = []) => {
        const response = await browserFetch(`${base}/api/entities`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, values, links }) });
        const body = await response.json() as { entity: { uid: string } };
        expect(response.status, JSON.stringify(body)).toBe(201);
        return body.entity.uid;
      };
      const milestone = await create('milestone', { name: 'Milestone' });
      const first = await create('task', { tracker: 'local', key: '1', title: 'First task', status: 'open' }, [{ edge: 'parent', target: milestone }]);
      const second = await create('task', { tracker: 'local', key: '2', title: 'Second task', status: 'open' }, [{ edge: 'blocks', side: 'to', target: first }]);
      const token = await issueCliToken(server.url, home);
      const cli = async (...args: string[]) => {
        const child = Bun.spawn([process.execPath, new URL('../scripts/madarch.ts', import.meta.url).pathname, 'work', 'list', '--api-url', base, '--json', ...args], { env: { ...process.env, MADARCH_TOKEN: token }, stdout: 'pipe', stderr: 'pipe' });
        const [exit, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        expect(exit, err + out).toBe(0);
        return JSON.parse(out) as { uid: string; ready: boolean; parent: string | null }[];
      };
      const all = await cli();
      expect(all.map(row => row.uid)).toEqual(expect.arrayContaining([milestone, first, second]));
      expect((await cli('--kind', 'task', '--parent', milestone)).map(row => row.uid)).toEqual([first]);
      const ready = await cli('--ready');
      expect(ready.some(row => row.uid === first)).toBe(true);
      expect(ready.some(row => row.uid === second)).toBe(false);
      const tasks = await cli('--kind', 'task');
      expect(tasks.map(row => row.uid)).toEqual(expect.arrayContaining([first, second]));
      expect(tasks.some(row => row.uid === milestone)).toBe(false);
      expect(roles()).toContain('work-queue');
      expect(roles()).toContain('work-comment');
    } finally { await server.stop(); await prepare(); }
  }, 120_000);

  test('an all-practice legacy product gains the work-queue binding without an undeclared registry', () => {
    const home = mkdtempSync(join(tmpdir(), 'madarch-practice-legacy-'));
    homes.push(home);
    const made = createDraft({ home, name: 'practice-legacy', template: 'everything', gitEnv: gitEnv(SAMPLE_IDENTITY) });
    if (made.outcome !== 'created') throw new Error(JSON.stringify(made));
    const product = made.folder;
    const template = starterTemplateOf('everything')!;
    for (const file of starterFilesFor(template)) {
      if (!file.path.startsWith('madarch/kinds/')) continue;
      const path = join(product, file.path);
      writeFileSync(path, readFileSync(path, 'utf8').replace('id: local.', 'id: practice.'));
    }
    const catalog = join(product, 'madarch/catalog.yaml');
    const doc = parseDocument(withoutRegistry(readFileSync(catalog, 'utf8')));
    doc.deleteIn(['semantic-bindings', 'work-queue']);
    doc.deleteIn(['semantic-bindings', 'work-comment']);
    writeFileSync(catalog, doc.toString({ lineWidth: 0 }));
    const beforeFeature = readFileSync(join(product, 'madarch/kinds/work/planning/feature.yaml'), 'utf8');

    const outcome = updateProductCatalogue({ productFolder: product });
    expect(outcome.exit, outcome.errors.join('\n')).toBe(0);
    expect(outcome.prints.join('\n')).toContain('skipped concept registry');
    const after = readFileSync(catalog, 'utf8');
    expect(after).not.toContain('concept-prefixes');
    expect(after).not.toContain('concept-authorities');
    expect(parseDocument(after).getIn(['semantic-bindings', 'work-queue'])).toBeDefined();
    expect(readFileSync(join(product, 'madarch/kinds/work/planning/feature.yaml'), 'utf8')).toBe(beforeFeature);
    const validated = validateProductManifests(product);
    expect(validated.ok, validated.ok ? '' : JSON.stringify(validated)).toBe(true);

    const again = updateProductCatalogue({ productFolder: product });
    expect(again.exit).toBe(0);
    expect(readFileSync(catalog, 'utf8')).toBe(after);
  });

  test('a concurrent kind edit is preserved and its unverified binding is left out in the same partial update', () => {
    const product = createDec5PlanningProduct(PLANNING_KINDS, true);
    const catalogPath = join(product, 'madarch/catalog.yaml');
    const initial = parseDocument(readFileSync(catalogPath, 'utf8'));
    for (const role of ['work-queue', 'work-queue-group']) initial.deleteIn(['semantic-bindings', role]);
    writeFileSync(catalogPath, initial.toString({ lineWidth: 0 }));
    const script = `
      import { mock } from 'bun:test';
      import * as fs from 'node:fs';
      import { join } from 'node:path';
      import { isMap, isSeq, parseDocument } from 'yaml';

      const actual = { ...fs };
      const product = process.argv[1];
      const featurePath = join(product, 'madarch/kinds/work/planning/feature.yaml');
      const milestonePath = join(product, 'madarch/kinds/work/planning/milestone.yaml');
      const catalogPath = join(product, 'madarch/catalog.yaml');
      const doc = parseDocument(actual.readFileSync(featurePath, 'utf8'));
      const fields = doc.get('fields', true);
      if (!isSeq(fields)) throw new Error('Expected fields');
      fields.items = fields.items.filter((item) => !(isMap(item) && item.get('name') === 'priority'));
      const custom = doc.toString({ lineWidth: 0 });
      let featureReads = 0;
      let injected = false;
      mock.module('node:fs', () => ({
        ...actual,
        readFileSync: (...args) => {
          const path = String(args[0]);
          if (path === featurePath) featureReads += 1;
          if (!injected && featureReads >= 2 && path === milestonePath) {
            injected = true;
            actual.writeFileSync(featurePath, custom);
          }
          return Reflect.apply(actual.readFileSync, actual, args);
        },
      }));
      const { updateProductCatalogue } = await import('./src/product/manifest.js');
      const outcome = updateProductCatalogue({ productFolder: product });
      const afterFeature = actual.readFileSync(featurePath, 'utf8');
      const afterCatalog = actual.readFileSync(catalogPath, 'utf8');
      const repeat = updateProductCatalogue({ productFolder: product });
      const afterRepeat = actual.readFileSync(catalogPath, 'utf8');
      console.log(JSON.stringify({
        outcome,
        repeat,
        injected,
        preserved: afterFeature === custom,
        hasWorkQueue: afterCatalog.includes('work-queue:'),
        hasWorkQueueGroup: afterCatalog.includes('work-queue-group:'),
        hasRegistry: afterCatalog.includes('concept-prefixes'),
        stableCatalog: afterRepeat === afterCatalog,
      }));
    `;
    const run = Bun.spawnSync([process.execPath, '-e', script, product], { cwd: process.cwd() });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const report = JSON.parse(run.stdout.toString()) as {
      outcome: { exit: number; errors: string[]; prints: string[] };
      repeat: { exit: number; errors: string[] };
      injected: boolean;
      preserved: boolean;
      hasWorkQueue: boolean;
      hasWorkQueueGroup: boolean;
      hasRegistry: boolean;
      stableCatalog: boolean;
    };
    expect(report.outcome.exit, report.outcome.errors.join('\n')).toBe(0);
    expect(report.injected).toBe(true);
    expect(report.preserved).toBe(true);
    expect(report.hasWorkQueue).toBe(true);
    expect(report.hasWorkQueueGroup).toBe(false);
    expect(report.hasRegistry).toBe(false);
    expect(report.repeat.exit).toBe(0);
    expect(report.stableCatalog).toBe(true);
    const validated = validateProductManifests(product);
    expect(validated.ok, validated.ok ? '' : JSON.stringify(validated)).toBe(true);
  });

  function addPreExistingFinding(product: string): string {
    const path = join(product, 'madarch/kinds/local/broken/broken.yaml');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'kinds: {}\n');
    return path;
  }

  function addConflictingLocalRule(product: string): void {
    const catalogPath = join(product, 'madarch/catalog.yaml');
    const doc = parseDocument(readFileSync(catalogPath, 'utf8'));
    const starter = parseDocument(STARTER).getIn(['problems', 'rules'], true);
    if (!isMap(starter)) throw new Error('Expected starter rules');
    const dead = starter.get('dead-export', true);
    if (!isMap(dead)) throw new Error('Expected dead-export rule');
    doc.deleteIn(['problems', 'rules', 'dead-export']);
    doc.setIn(['problems', 'rules', 'local.dead-export'], doc.createNode(dead.toJSON()));
    writeFileSync(catalogPath, doc.toString({ lineWidth: 0 }));
  }

  test('refuses an update that would add a second finding to a product with a pre-existing one', () => {
    for (const [label, customize] of [
      ['original Dec 5 catalogue', (_product: string) => {}],
      ['locally edited kinds', (product: string) => {
        const milestone = join(product, 'madarch/kinds/work/planning/milestone.yaml');
        writeFileSync(milestone, readFileSync(milestone, 'utf8') + '# Local milestone edit\n');
      }],
    ] as const) {
      const product = createDec5PlanningProduct(PLANNING_KINDS, true);
      customize(product);
      addPreExistingFinding(product);
      addConflictingLocalRule(product);
      const catalogPath = join(product, 'madarch/catalog.yaml');
      const beforeCatalog = readFileSync(catalogPath);
      const beforeFeature = readFileSync(join(product, 'madarch/kinds/work/planning/feature.yaml'));
      const before = validateProductManifests(product);
      expect(before.ok, label).toBe(false);
      if (!before.ok) {
        expect(before.findings.some(finding => finding.message.includes('"kinds" is not declared here')), label).toBe(true);
        expect(before.findings.length, label).toBeGreaterThan(1);
      }

      const outcome = updateProductCatalogue({ productFolder: product });
      expect(outcome.exit, `${label}: ${outcome.errors.join('\n')}`).toBe(1);
      expect(outcome.errors.join('\n'), label).toContain('already declared by the rule');
      expect(readFileSync(catalogPath), label).toEqual(beforeCatalog);
      expect(readFileSync(join(product, 'madarch/kinds/work/planning/feature.yaml')), label).toEqual(beforeFeature);
      const after = validateProductManifests(product);
      expect(after.ok, label).toBe(false);
      if (!after.ok && !before.ok) expect(after.findings.length, label).toBe(before.findings.length);

      const again = updateProductCatalogue({ productFolder: product });
      expect(again.exit, label).toBe(1);
      expect(again.errors.join('\n'), label).toContain('already declared by the rule');
      expect(readFileSync(catalogPath), label).toEqual(beforeCatalog);
    }
  });

  test('a pre-existing finding does not block an update that introduces none, and a repeat changes nothing', () => {
    const product = createDec5PlanningProduct(PLANNING_KINDS, true);
    addPreExistingFinding(product);
    const before = validateProductManifests(product);
    expect(before.ok).toBe(false);
    if (!before.ok) expect(before.findings.some(finding => finding.message.includes('"kinds" is not declared here'))).toBe(true);

    const outcome = updateProductCatalogue({ productFolder: product });
    expect(outcome.exit, outcome.errors.join('\n')).toBe(0);
    const after = validateProductManifests(product);
    expect(after.ok).toBe(false);
    if (!after.ok) {
      expect(after.findings).toHaveLength(1);
      expect(after.findings[0]!.message).toBe('"kinds" is not declared here: kind names and groups come from the folder layout');
    }
    const catalogAfter = readFileSync(join(product, 'madarch/catalog.yaml'), 'utf8');
    expect(catalogAfter).toContain('work-queue:');
    const again = updateProductCatalogue({ productFolder: product });
    expect(again.exit, again.errors.join('\n')).toBe(0);
    expect(readFileSync(join(product, 'madarch/catalog.yaml'), 'utf8')).toBe(catalogAfter);
  });

  test('a concurrent local edit keeps a pre-existing finding at one finding across the partial update and repeat', () => {
    const product = createDec5PlanningProduct(PLANNING_KINDS, true);
    addPreExistingFinding(product);
    const catalogPath = join(product, 'madarch/catalog.yaml');
    const initial = parseDocument(readFileSync(catalogPath, 'utf8'));
    for (const role of ['work-queue', 'work-queue-group']) initial.deleteIn(['semantic-bindings', role]);
    writeFileSync(catalogPath, initial.toString({ lineWidth: 0 }));
    const script = `
      import { mock } from 'bun:test';
      import * as fs from 'node:fs';
      import { join } from 'node:path';
      import { isMap, isSeq, parseDocument } from 'yaml';

      const actual = { ...fs };
      const product = process.argv[1];
      const featurePath = join(product, 'madarch/kinds/work/planning/feature.yaml');
      const milestonePath = join(product, 'madarch/kinds/work/planning/milestone.yaml');
      const catalogPath = join(product, 'madarch/catalog.yaml');
      const doc = parseDocument(actual.readFileSync(featurePath, 'utf8'));
      const fields = doc.get('fields', true);
      if (!isSeq(fields)) throw new Error('Expected fields');
      fields.items = fields.items.filter((item) => !(isMap(item) && item.get('name') === 'priority'));
      const custom = doc.toString({ lineWidth: 0 });
      let featureReads = 0;
      let injected = false;
      mock.module('node:fs', () => ({
        ...actual,
        readFileSync: (...args) => {
          const path = String(args[0]);
          if (path === featurePath) featureReads += 1;
          if (!injected && featureReads >= 2 && path === milestonePath) {
            injected = true;
            actual.writeFileSync(featurePath, custom);
          }
          return Reflect.apply(actual.readFileSync, actual, args);
        },
      }));
      const { updateProductCatalogue } = await import('./src/product/manifest.js');
      const outcome = updateProductCatalogue({ productFolder: product });
      const afterFeature = actual.readFileSync(featurePath, 'utf8');
      const afterCatalog = actual.readFileSync(catalogPath, 'utf8');
      const repeat = updateProductCatalogue({ productFolder: product });
      const afterRepeat = actual.readFileSync(catalogPath, 'utf8');
      console.log(JSON.stringify({
        outcome,
        repeat,
        injected,
        preserved: afterFeature === custom,
        hasWorkQueue: afterCatalog.includes('work-queue:'),
        hasWorkQueueGroup: afterCatalog.includes('work-queue-group:'),
        hasRegistry: afterCatalog.includes('concept-prefixes'),
        stableCatalog: afterRepeat === afterCatalog,
      }));
    `;
    const run = Bun.spawnSync([process.execPath, '-e', script, product], { cwd: process.cwd() });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const report = JSON.parse(run.stdout.toString()) as {
      outcome: { exit: number; errors: string[]; prints: string[] };
      repeat: { exit: number; errors: string[] };
      injected: boolean;
      preserved: boolean;
      hasWorkQueue: boolean;
      hasWorkQueueGroup: boolean;
      hasRegistry: boolean;
      stableCatalog: boolean;
    };
    expect(report.outcome.exit, report.outcome.errors.join('\n')).toBe(0);
    expect(report.injected).toBe(true);
    expect(report.preserved).toBe(true);
    expect(report.hasWorkQueue).toBe(true);
    expect(report.hasWorkQueueGroup).toBe(false);
    expect(report.hasRegistry).toBe(false);
    expect(report.repeat.exit).toBe(0);
    expect(report.stableCatalog).toBe(true);
    const validated = validateProductManifests(product);
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.findings).toHaveLength(1);
      expect(validated.findings[0]!.message).toBe('"kinds" is not declared here: kind names and groups come from the folder layout');
    }
  });

  test('a concurrent edit that adds a second finding is refused even with a pre-existing finding', () => {
    const product = createDec5PlanningProduct(PLANNING_KINDS, true);
    addPreExistingFinding(product);
    const catalogPath = join(product, 'madarch/catalog.yaml');
    const beforeCatalog = readFileSync(catalogPath);
    const script = `
      import { mock } from 'bun:test';
      import * as fs from 'node:fs';
      import { join } from 'node:path';

      const actual = { ...fs };
      const product = process.argv[1];
      const featurePath = join(product, 'madarch/kinds/work/planning/feature.yaml');
      const milestonePath = join(product, 'madarch/kinds/work/planning/milestone.yaml');
      const custom = 'kinds: {}\\n';
      let featureReads = 0;
      let injected = false;
      mock.module('node:fs', () => ({
        ...actual,
        readFileSync: (...args) => {
          const path = String(args[0]);
          if (path === featurePath) featureReads += 1;
          if (!injected && featureReads >= 2 && path === milestonePath) {
            injected = true;
            actual.writeFileSync(featurePath, custom);
          }
          return Reflect.apply(actual.readFileSync, actual, args);
        },
      }));
      const { updateProductCatalogue } = await import('./src/product/manifest.js');
      const outcome = updateProductCatalogue({ productFolder: product });
      const afterFeature = actual.readFileSync(featurePath, 'utf8');
      console.log(JSON.stringify({ outcome, injected, preserved: afterFeature === custom }));
    `;
    const run = Bun.spawnSync([process.execPath, '-e', script, product], { cwd: process.cwd() });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const report = JSON.parse(run.stdout.toString()) as {
      outcome: { exit: number; errors: string[]; prints: string[] };
      injected: boolean;
      preserved: boolean;
    };
    expect(report.injected).toBe(true);
    expect(report.preserved).toBe(true);
    expect(report.outcome.exit).toBe(1);
    expect(report.outcome.errors.join('\n')).toContain('"kinds" is not declared here');
    expect(readFileSync(catalogPath)).toEqual(beforeCatalog);
  });

  test('does not add a binding when a customized edge excludes its kind', () => {
    const product = createDec5PlanningProduct(PLANNING_KINDS, true);
    const catalog = join(product, 'madarch/catalog.yaml');
    const doc = parseDocument(readFileSync(catalog, 'utf8'));
    const edges = doc.get('edges', true);
    if (!isSeq(edges)) throw new Error('Expected edges');
    const starter = parseDocument(STARTER).get('edges', true);
    if (!isSeq(starter)) throw new Error('Expected starter edges');
    const blocks = starter.items.find(item => isMap(item) && item.get('name') === 'blocks');
    if (!isMap(blocks)) throw new Error('Expected blocks edge');
    const custom = doc.createNode(blocks.toJSON());
    if (!isMap(custom)) throw new Error('Expected edge mapping');
    custom.set(doc.createNode('from'), doc.createNode(['task', 'feature']));
    custom.set(doc.createNode('to'), doc.createNode(['feature']));
    edges.items.push(custom);
    writeFileSync(catalog, doc.toString({ lineWidth: 0 }));
    expect(updateProductCatalogue({ productFolder: product }).exit).toBe(0);
    expect(parseDocument(readFileSync(catalog, 'utf8')).hasIn(['semantic-bindings', 'work-queue'])).toBe(false);
    const validated = validateProductManifests(product);
    expect(validated.ok, JSON.stringify(validated)).toBe(true);
  });

  test('upgrades all four Dec 5 planning kinds, reconciles missing relations and filtered edges under --kinds-only, and passes validation', () => {
    const product = createDec5PlanningProduct();
    const outcome = updateProductCatalogue({ productFolder: product, kindsOnly: true });
    expect(outcome).toMatchObject({ exit: 0, errors: [] });

    for (const kind of PLANNING_KINDS) {
      const asset = `work/planning/${kind}.yaml`;
      expect(readFileSync(join(product, 'madarch/kinds', asset), 'utf8')).toBe(CATALOG_FILES[asset]!);
    }

    const updatedCatalog = readFileSync(join(product, 'madarch/catalog.yaml'), 'utf8');
    const doc = parseDocument(updatedCatalog);
    const parsed = doc.toJS() as {
      catalog: Record<string, Record<string, unknown>>;
      edges: { name: string; from: string[]; to: string[] }[];
      problems?: { rules?: Record<string, unknown> };
    };
    expect(parsed.catalog['concept-authorities']).toBeUndefined();
    expect(parsed.catalog['concept-prefixes']).toBeUndefined();
    expect(parsed.problems?.rules?.['wiki.open-question']).toBeUndefined();

    for (const rel of PLANNING_RELATIONS_TO_STRIP) {
      expect(parsed.catalog['relations']?.[rel]).toBeDefined();
    }

    const addedEdges = new Map(parsed.edges.map(edge => [edge.name, edge]));
    for (const edgeName of ['parent', 'blocks', 'appliesTo', 'work-executor']) {
      const edge = addedEdges.get(edgeName);
      expect(edge).toBeDefined();
      expect(edge!.from).not.toContain('native-task');
      expect(edge!.to).not.toContain('native-task');
    }
    expect(addedEdges.get('parent')!.from).toEqual(['epic', 'feature', 'milestone', 'stage', 'task']);
    expect(addedEdges.get('blocks')!.to).toEqual(['epic', 'feature', 'milestone', 'stage', 'task']);
    expect(addedEdges.get('appliesTo')).toMatchObject({ from: ['comment'], to: ['epic', 'feature', 'milestone', 'stage', 'task'] });
    expect(addedEdges.get('work-executor')).toMatchObject({ from: ['epic', 'feature', 'milestone', 'stage', 'task'], to: ['person'] });
    expect(addedEdges.has('work-reservation-root')).toBe(false);
    expect(addedEdges.has('work-order-exception-task')).toBe(false);

    const validated = validateProductManifests(product);
    expect(validated.ok, validated.ok ? '' : JSON.stringify(validated.findings)).toBe(true);
    if (validated.ok) expect(validated.value?.manifest.findings).toEqual([]);

    const second = updateProductCatalogue({ productFolder: product, kindsOnly: true });
    expect(second).toMatchObject({ exit: 0, errors: [], prints: ['Starter kind declarations: nothing changed'] });
    expect(readFileSync(join(product, 'madarch/catalog.yaml'), 'utf8')).toBe(updatedCatalog);
  });

  test('upgrades intermediate local.milestone starter revisions (pre-origin and pre-labels)', () => {
    for (const fixtureName of ['milestone-local-pre-origin', 'milestone-local-pre-labels']) {
      const product = createDec5PlanningProduct();
      const milestonePath = join(product, 'madarch/kinds/work/planning/milestone.yaml');
      writeFileSync(milestonePath, dec5Fixture(fixtureName));

      const outcome = updateProductCatalogue({ productFolder: product, kindsOnly: true });
      expect(outcome).toMatchObject({ exit: 0, errors: [] });
      expect(readFileSync(milestonePath, 'utf8')).toBe(CATALOG_FILES['work/planning/milestone.yaml']!);
      expect(validateProductManifests(product).ok).toBe(true);
    }
  });

  test('skips customized Dec 5 planning kinds, omits deleted kinds from added edges, and preserves user relations and edges', () => {
    const product = createDec5PlanningProduct(['epic', 'feature', 'milestone']);
    const milestonePath = join(product, 'madarch/kinds/work/planning/milestone.yaml');
    const customizedMilestone = dec5Fixture('milestone') + '# Custom milestone note\n';
    writeFileSync(milestonePath, customizedMilestone);

    const stagePath = join(product, 'madarch/kinds/work/planning/stage.yaml');

    const catalogPath = join(product, 'madarch/catalog.yaml');
    const catalogDoc = parseDocument(readFileSync(catalogPath, 'utf8'));
    catalogDoc.setIn(['catalog', 'relations', 'blocks'], { labels: { en: { out: 'custom-blocks', in: 'custom-blocked-by' }, ru: { out: 'своя блокировка', in: 'своя зависимость' } } });
    const customParentEdge = {
      name: 'parent',
      from: ['epic', 'feature', 'task'],
      to: ['epic', 'feature', 'task'],
      behaviour: 'hierarchy',
      labels: { en: { out: 'custom parent', in: 'custom child' }, ru: { out: 'свой родитель', in: 'свой потомок' } },
      cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } },
    };
    const edges = catalogDoc.get('edges', true);
    if (isSeq(edges)) {
      edges.items.push(catalogDoc.createNode(customParentEdge));
    }
    writeFileSync(catalogPath, catalogDoc.toString({ lineWidth: 0 }));

    const outcome = updateProductCatalogue({ productFolder: product, kindsOnly: true });
    expect(outcome).toMatchObject({ exit: 0, errors: [] });
    expect(outcome.prints.join('\n')).toContain(`${milestonePath}:1: skipped catalogue update: declaration differs from known starter versions`);
    expect(readFileSync(milestonePath, 'utf8')).toBe(customizedMilestone);
    expect(existsSync(stagePath)).toBe(false);
    expect(readFileSync(join(product, 'madarch/kinds/work/planning/epic.yaml'), 'utf8')).toBe(CATALOG_FILES['work/planning/epic.yaml']!);
    expect(readFileSync(join(product, 'madarch/kinds/work/planning/feature.yaml'), 'utf8')).toBe(CATALOG_FILES['work/planning/feature.yaml']!);

    const afterParsed = parseDocument(readFileSync(catalogPath, 'utf8')).toJS() as {
      catalog: { relations: Record<string, { labels: { en: { out: string } } }> };
      edges: { name: string; from: string[]; to: string[]; labels: { en: { out: string } } }[];
    };
    expect(afterParsed.catalog.relations['blocks']?.labels.en.out).toBe('custom-blocks');
    const byName = new Map(afterParsed.edges.map(edge => [edge.name, edge]));
    expect(byName.get('parent')?.labels.en.out).toBe('custom parent');
    expect(byName.get('blocks')).toBeDefined();
    expect(byName.get('blocks')!.from).not.toContain('stage');
    expect(byName.get('blocks')!.to).not.toContain('stage');
    expect(byName.get('work-executor')).toBeDefined();
    expect(byName.get('work-executor')!.from).not.toContain('stage');

    const validated = validateProductManifests(product);
    expect(validated.ok, validated.ok ? '' : JSON.stringify(validated.findings)).toBe(true);
  });

  test('preserves concurrent edits to catalog.yaml and writes metadata and dependencies in one atomic replace', () => {
    const products = Array.from({ length: 3 }, seededProduct);
    for (const product of products) {
      const path = join(product, 'madarch/catalog.yaml');
      const doc = parseDocument(withoutRegistry(readFileSync(path, 'utf8')));
      doc.deleteIn(['mapping', 'beads']);
      doc.deleteIn(['problems', 'rules', 'wiki.open-question']);
      doc.deleteIn(['semantic-bindings', 'work-queue']);
      doc.deleteIn(['semantic-bindings', 'work-queue-group']);
      const edges = doc.get('edges', true);
      if (!isSeq(edges)) throw new Error('The starter catalogue has no edge sequence');
      edges.items = edges.items.filter(item => !isMap(item) || item.get('name') !== 'blocks');
      writeFileSync(path, doc.toString({ lineWidth: 0 }));
      for (const kind of PLANNING_KINDS) {
        writeFileSync(join(product, `madarch/kinds/work/planning/${kind}.yaml`), dec5Fixture(kind));
      }
      const baseline = validateProductManifests(product);
      expect(baseline.ok ? [] : baseline.findings.map(({ file, line, message }) => `${file}:${line}: ${message}`)).toEqual([]);
    }

    const script = `
      import { mock } from 'bun:test';
      import * as fs from 'node:fs';
      import { join } from 'node:path';
      import { parseDocument } from 'yaml';
      import { CATALOG_FILES } from './src/knowledge/catalog-assets.js';

      const actual = { ...fs };
      const setup = (root) => ({
        root,
        catalogPath: join(root, 'madarch/catalog.yaml'),
        milestonePath: join(root, 'madarch/kinds/work/planning/milestone.yaml'),
      });
      const [kindsCase, atomicCase, fullCase] = process.argv.slice(1).map(setup);
      const originalCatalog = actual.readFileSync(fullCase.catalogPath, 'utf8');
      const dec5Milestone = actual.readFileSync(fullCase.milestonePath, 'utf8');

      let injectTarget = null;
      let injectNote = '';
      let injected = false;
      let directCatalogWrites = 0;
      let atomicCatalogRenames = 0;
      let watchedCatalog = null;

      mock.module('node:fs', () => ({
        ...actual,
        readFileSync: (...args) => {
          const res = Reflect.apply(actual.readFileSync, actual, args);
          if (!injected && injectTarget !== null && String(args[0]) === injectTarget.milestonePath) {
            injected = true;
            const prev = actual.readFileSync(injectTarget.catalogPath, 'utf8');
            actual.writeFileSync(injectTarget.catalogPath, prev + injectNote);
          }
          return res;
        },
        writeFileSync: (...args) => {
          if (watchedCatalog !== null && String(args[0]) === watchedCatalog) directCatalogWrites += 1;
          return Reflect.apply(actual.writeFileSync, actual, args);
        },
        renameSync: (...args) => {
          if (watchedCatalog !== null && String(args[1]) === watchedCatalog) atomicCatalogRenames += 1;
          return Reflect.apply(actual.renameSync, actual, args);
        },
      }));

      const { updateProductCatalogue } = await import('./src/product/manifest.js');
      const hasBlocksDecl = (text) => {
        const parsed = parseDocument(text).toJS();
        return parsed.edges.some(edge => edge.name === 'blocks');
      };
      // 1. Concurrent edit during --kinds-only scan must fail CAS without touching catalog.yaml or milestone.yaml.
      injectTarget = kindsCase;
      injectNote = '# concurrent kinds-only edit\\n';
      injected = false;
      const kindsOutcome = updateProductCatalogue({ productFolder: kindsCase.root, kindsOnly: true });
      const kindsCatalog = actual.readFileSync(kindsCase.catalogPath, 'utf8');
      const kindsMilestone = actual.readFileSync(kindsCase.milestonePath, 'utf8');

      // 2. Full mode without conflict must apply metadata and dependencies in one atomic rename, zero direct writes.
      injectTarget = null;
      watchedCatalog = atomicCase.catalogPath;
      directCatalogWrites = 0;
      atomicCatalogRenames = 0;
      const atomicOutcome = updateProductCatalogue({ productFolder: atomicCase.root });
      const atomicCatalog = actual.readFileSync(atomicCase.catalogPath, 'utf8');
      const atomicMilestone = actual.readFileSync(atomicCase.milestonePath, 'utf8');

      // 3. Concurrent edit during full mode must fail CAS without writing metadata, dependencies, or milestone.yaml.
      injectTarget = fullCase;
      injectNote = '# concurrent full edit\\n';
      injected = false;
      watchedCatalog = null;
      const fullOutcome = updateProductCatalogue({ productFolder: fullCase.root });
      const fullCatalog = actual.readFileSync(fullCase.catalogPath, 'utf8');
      const fullMilestone = actual.readFileSync(fullCase.milestonePath, 'utf8');

      console.log(JSON.stringify({
        kindsCase: {
          kindsOutcome,
          keptEdit: kindsCatalog === originalCatalog + '# concurrent kinds-only edit\\n',
          hasBlocks: hasBlocksDecl(kindsCatalog),
          milestoneUnchanged: kindsMilestone === dec5Milestone,
        },
        atomicCase: {
          atomicOutcome,
          directCatalogWrites,
          atomicCatalogRenames,
          hasRule: atomicCatalog.includes('wiki.open-question'),
          hasPrefixes: atomicCatalog.includes('concept-prefixes'),
          hasBlocks: hasBlocksDecl(atomicCatalog),
          milestoneUpdated: atomicMilestone === CATALOG_FILES['work/planning/milestone.yaml'],
        },
        fullCase: {
          fullOutcome,
          keptEdit: fullCatalog === originalCatalog + '# concurrent full edit\\n',
          noRule: !fullCatalog.includes('wiki.open-question'),
          hasBlocks: hasBlocksDecl(fullCatalog),
          milestoneUnchanged: fullMilestone === dec5Milestone,
        },
      }));
    `;
    const run = Bun.spawnSync([process.execPath, '-e', script, ...products], { cwd: process.cwd() });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    const report = JSON.parse(run.stdout.toString()) as {
      kindsCase: { kindsOutcome: { exit: number; errors: string[]; prints: string[] }; keptEdit: boolean; hasBlocks: boolean; milestoneUnchanged: boolean };
      atomicCase: { atomicOutcome: { exit: number; errors: string[]; prints: string[] }; directCatalogWrites: number; atomicCatalogRenames: number; hasRule: boolean; hasPrefixes: boolean; hasBlocks: boolean; milestoneUpdated: boolean };
      fullCase: { fullOutcome: { exit: number; errors: string[]; prints: string[] }; keptEdit: boolean; noRule: boolean; hasBlocks: boolean; milestoneUnchanged: boolean };
    };

    expect(report.kindsCase.kindsOutcome.exit).toBe(0);
    expect(report.kindsCase.kindsOutcome.errors).toEqual([]);
    expect(report.kindsCase.kindsOutcome.prints.join('\n')).toContain('skipped catalogue update: declaration changed during the update');
    expect(report.kindsCase.keptEdit).toBe(true);
    expect(report.kindsCase.hasBlocks).toBe(false);
    expect(report.kindsCase.milestoneUnchanged).toBe(true);

    expect(report.atomicCase.atomicOutcome.exit, JSON.stringify(report.atomicCase.atomicOutcome)).toBe(0);
    expect(report.atomicCase.atomicOutcome.errors).toEqual([]);
    expect(report.atomicCase.directCatalogWrites).toBe(0);
    expect(report.atomicCase.atomicCatalogRenames).toBe(1);
    expect(report.atomicCase.hasRule).toBe(true);
    expect(report.atomicCase.hasPrefixes).toBe(true);
    expect(report.atomicCase.hasBlocks).toBe(true);
    expect(report.atomicCase.milestoneUpdated).toBe(true);

    expect(report.fullCase.fullOutcome.exit).toBe(0);
    expect(report.fullCase.fullOutcome.errors).toEqual([]);
    expect(report.fullCase.fullOutcome.prints.join('\n')).toContain('skipped catalogue update: declaration changed during the update');
    expect(report.fullCase.fullOutcome.prints.join('\n')).not.toContain('declares wiki.open-question now');
    expect(report.fullCase.keptEdit).toBe(true);
    expect(report.fullCase.noRule).toBe(true);
    expect(report.fullCase.hasBlocks).toBe(false);
    expect(report.fullCase.milestoneUnchanged).toBe(true);
  });

  test('skips updates and leaves dependent kinds untouched when madarch/catalog.yaml is a symlink', () => {
    const product = join(folder, 'symlink-catalog');
    const external = join(folder, 'external');
    mkdirSync(join(product, 'madarch/kinds/work/planning'), { recursive: true });
    mkdirSync(external, { recursive: true });

    const externalCatalog = join(external, 'catalog.yaml');
    const initialCatalog = stripDec5PlanningMetadata(STARTER);
    writeFileSync(externalCatalog, initialCatalog);
    symlinkSync(externalCatalog, join(product, 'madarch/catalog.yaml'));

    const milestonePath = join(product, 'madarch/kinds/work/planning/milestone.yaml');
    const initialMilestone = dec5Fixture('milestone');
    writeFileSync(milestonePath, initialMilestone);

    for (const kindsOnly of [true, false]) {
      const outcome = updateProductCatalogue({ productFolder: product, kindsOnly });
      expect(outcome).toMatchObject({ exit: 0, errors: [] });
      expect(outcome.prints.join('\n')).toContain('skipped catalogue update: declaration or its directory is linked or is not a regular file');
      expect(readFileSync(externalCatalog, 'utf8')).toBe(initialCatalog);
      expect(readFileSync(milestonePath, 'utf8')).toBe(initialMilestone);
    }
  });

  test('blocks kind updates on incompatible catalog, catalog.relations, or edges structure and initializes empty YAML keys', () => {
    const initialMilestone = dec5Fixture('milestone');
    const baseStripped = stripDec5PlanningMetadata(STARTER);
    const relationsSeqDoc = parseDocument(baseStripped);
    relationsSeqDoc.setIn(['catalog', 'relations'], []);
    const relationsSeqCatalog = relationsSeqDoc.toString({ lineWidth: 0 });

    const edgesMapDoc = parseDocument(baseStripped);
    edgesMapDoc.set('edges', {});
    const edgesMapCatalog = edgesMapDoc.toString({ lineWidth: 0 });

    const incompatibleCases: { label: string; catalogText: string; kindsOnly: boolean }[] = [
      { label: 'catalog sequence', catalogText: 'catalog: []\n', kindsOnly: true },
      { label: 'relations sequence (kindsOnly)', catalogText: relationsSeqCatalog, kindsOnly: true },
      { label: 'relations sequence (full)', catalogText: relationsSeqCatalog, kindsOnly: false },
      { label: 'edges mapping', catalogText: edgesMapCatalog, kindsOnly: true },
    ];

    for (const entry of incompatibleCases) {
      const sub = join(folder, `incompatible-${entry.label.replaceAll(/[^a-z0-9]/gi, '-')}`);
      mkdirSync(join(sub, 'madarch/kinds/work/planning'), { recursive: true });
      const catalogPath = join(sub, 'madarch/catalog.yaml');
      const milestonePath = join(sub, 'madarch/kinds/work/planning/milestone.yaml');
      writeFileSync(catalogPath, entry.catalogText);
      writeFileSync(milestonePath, initialMilestone);

      const outcome = updateProductCatalogue({ productFolder: sub, kindsOnly: entry.kindsOnly });
      expect(outcome.exit, entry.label).toBe(0);
      expect(outcome.errors, entry.label).toEqual([]);
      expect(outcome.prints.join('\n'), entry.label).toContain('skipped catalogue update:');
      expect(readFileSync(catalogPath, 'utf8'), entry.label).toBe(entry.catalogText);
      expect(readFileSync(milestonePath, 'utf8'), entry.label).toBe(initialMilestone);
    }

    // An empty `edges:` key (Scalar { value: null }) must initialize cleanly.
    const emptyKeys = seededProduct();
    const emptyCatalogPath = join(emptyKeys, 'madarch/catalog.yaml');
    const emptyDoc = parseDocument(readFileSync(emptyCatalogPath, 'utf8'));
    emptyDoc.set('edges', null);
    writeFileSync(emptyCatalogPath, emptyDoc.toString({ lineWidth: 0 }));

    const emptyOutcome = updateProductCatalogue({ productFolder: emptyKeys });
    expect(emptyOutcome).toMatchObject({ exit: 0, errors: [] });
    const parsedEmpty = parseDocument(readFileSync(join(emptyKeys, 'madarch/catalog.yaml'), 'utf8')).toJS() as {
      catalog: { relations: Record<string, unknown> };
      edges: { name: string }[];
    };
    expect(parsedEmpty.catalog.relations['blocks']).toBeDefined();
    expect(parsedEmpty.catalog.relations['work-executor']).toBeDefined();
    expect(parsedEmpty.edges.map(edge => edge.name)).toContain('blocks');
    for (const kind of PLANNING_KINDS) {
      expect(readFileSync(join(emptyKeys, `madarch/kinds/work/planning/${kind}.yaml`), 'utf8')).toBe(CATALOG_FILES[`work/planning/${kind}.yaml`]!);
    }
  });

  test('ignores inline catalog.kinds fallback, skips symlinked kinds in edges, and returns exit 1 when madarch/kinds is a file', () => {
    const inlineFallback = join(folder, 'inline-fallback');
    mkdirSync(join(inlineFallback, 'madarch/kinds/work/planning'), { recursive: true });
    mkdirSync(join(inlineFallback, 'external'), { recursive: true });
    const doc = parseDocument(stripDec5PlanningMetadata(STARTER));
    doc.set('kinds', { stage: { group: 'work.planning', title: 'label' } });
    writeFileSync(join(inlineFallback, 'madarch/catalog.yaml'), doc.toString({ lineWidth: 0 }));
    writeFileSync(join(inlineFallback, 'madarch/kinds/work/planning/milestone.yaml'), dec5Fixture('milestone'));
    const linkedStage = join(inlineFallback, 'external/stage.yaml');
    writeFileSync(linkedStage, dec5Fixture('stage'));
    symlinkSync(linkedStage, join(inlineFallback, 'madarch/kinds/work/planning/stage.yaml'));

    const inlineOutcome = updateProductCatalogue({ productFolder: inlineFallback, kindsOnly: true });
    expect(inlineOutcome).toMatchObject({ exit: 0, errors: [] });
    const parsedInline = parseDocument(readFileSync(join(inlineFallback, 'madarch/catalog.yaml'), 'utf8')).toJS() as {
      edges: { name: string; from: string[]; to: string[] }[];
    };
    const blocksEdge = parsedInline.edges.find(edge => edge.name === 'blocks');
    expect(blocksEdge).toBeDefined();
    expect(blocksEdge!.from).not.toContain('stage');
    expect(blocksEdge!.to).not.toContain('stage');
    expect(readFileSync(linkedStage, 'utf8')).toBe(dec5Fixture('stage'));

    const kindsAsFile = join(folder, 'kinds-as-file');
    mkdirSync(join(kindsAsFile, 'madarch'), { recursive: true });
    writeFileSync(join(kindsAsFile, 'madarch/catalog.yaml'), STARTER);
    writeFileSync(join(kindsAsFile, 'madarch/kinds'), 'not a directory\n');

    const errorOutcome = updateProductCatalogue({ productFolder: kindsAsFile, kindsOnly: true });
    expect(errorOutcome.exit).toBe(1);
    expect(errorOutcome.errors.length).toBeGreaterThan(0);
  });
});