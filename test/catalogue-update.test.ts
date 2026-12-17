/**
 * `madarch catalogue update` (ALX-3472; the review's second finding): a rule the engine's starter catalogue gained
 * reaches a product that already existed only through the product's own `madarch/catalog.yaml`, and the Problems page
 * runs the rules that file declares. The product's own rules stand as written, including disabled rules.
 *
 * The same command carries the concept-id registry (ALX-3997): a product made before the starter set declared
 * `catalog.concept-authorities` and `catalog.concept-prefixes` gains both maps with the starter's own words, and a
 * product that declares either map keeps its own entries and gains only the starter's remaining ones.
 */
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isMap, parseDocument } from 'yaml';
import { PLUGINS_LOCK_FILE, parsePluginLock } from '../src/plugin/lock.js';
import { BUNDLED_PLUGINS } from '../src/plugin/bundled.js';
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

  function previousPluginProduct() {
    const product = seededProduct();
    const lock = join(product, PLUGINS_LOCK_FILE);
    const previous = join(import.meta.dir, 'fixtures/plugin-release-917462379');
    const env = gitEnv(SAMPLE_IDENTITY);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: product, env, encoding: 'utf8' }).trim();
    const update = (...args: string[]) => Bun.spawnSync([process.execPath, 'scripts/madarch.ts',
      'catalogue', 'update', '--product', product, ...args], { env });
    rmSync(join(product, 'plugins'), { recursive: true });
    execFileSync('tar', ['-xzf', join(previous, 'plugins.tar.gz'), '-C', product]);
    const foreign = `  - { id: local-plugin, version: "1.0.0", closure: ${'a'.repeat(64)}, path: plugins/local-plugin } # keep this entry\n`;
    writeFileSync(lock, readFileSync(join(previous, 'plugins.lock'), 'utf8') + foreign);
    git('add', '-f', '-A', '--', 'plugins', PLUGINS_LOCK_FILE);
    git('commit', '-qm', 'Install previous bundle');
    return { product, lock, foreign, git, update };
  }

  test.skipIf(process.platform === 'win32')('catalogue update preserves local plugins and unrelated staging and commits only recognized sources and lock', () => {
    const { product, lock, foreign, git, update } = previousPluginProduct();
    const plugin = (id: string) => join(product, 'plugins', id);
    const prompt = join(plugin('agent-fill'), 'prompt.md');
    writeFileSync(prompt, readFileSync(prompt, 'utf8') + '\nProduct-local task.\n');
    writeFileSync(join(plugin('glossary'), 'extra.txt'), 'a product-local file');
    rmSync(plugin('test-quarantine'), { recursive: true });
    rmSync(plugin('imports'), { recursive: true });
    symlinkSync(plugin('git'), plugin('imports'), 'dir');
    writeFileSync(join(product, 'unrelated.txt'), 'staged separately');
    git('add', '--', 'unrelated.txt');
    const oldLock = readFileSync(lock, 'utf8');
    const before = git('rev-parse', 'HEAD');
    expect(update('--kinds-only').exitCode).toBe(0);
    expect(readFileSync(lock, 'utf8')).toBe(oldLock);
    const result = update();
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    for (const id of ['agent-fill', 'glossary', 'test-quarantine', 'imports']) {
      expect(result.stdout.toString()).toContain(`skipped bundled plugin ${id}`);
    }
    expect(readFileSync(prompt, 'utf8')).toEndWith('Product-local task.\n');
    expect(readFileSync(lock, 'utf8')).toEndWith(foreign);
    const changed = git('diff', '--name-only', before, 'HEAD').split('\n');
    expect(changed).toContain(PLUGINS_LOCK_FILE);
    expect(changed.some(path => path.startsWith('plugins/'))).toBe(true);
    expect(changed.every(path => path === PLUGINS_LOCK_FILE || /^plugins\/(db-schema|disk|git)\//.test(path))).toBe(true);
    expect(git('diff', '--cached', '--name-only')).toBe('unrelated.txt');

    const current = parsePluginLock(readFileSync(lock, 'utf8'));
    const old = parsePluginLock(oldLock);
    if (!current.ok || !old.ok) throw new Error('Expected valid plugin locks');
    for (const entry of current.entries) {
      const bundled = BUNDLED_PLUGINS.find(plugin => plugin.id === entry.id);
      const changed = ['db-schema', 'disk', 'git'].includes(entry.id);
      const expected = changed ? bundled?.hash : old.entries.find(held => held.id === entry.id)?.closure;
      if (expected === undefined) throw new Error(`Missing expected lock for ${entry.id}`);
      expect(entry.closure).toBe(expected);
    }
    const head = git('rev-parse', 'HEAD');
    expect(update().exitCode).toBe(0);
    expect(git('rev-parse', 'HEAD')).toBe(head);
  });

  test.skipIf(process.platform === 'win32')('catalogue update restores plugin files and the lock if the Git commit is refused', () => {
    const { product, lock, git, update } = previousPluginProduct();
    const before = git('rev-parse', 'HEAD');
    const text = readFileSync(lock, 'utf8');
    const hooks = join(product, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    const hook = join(hooks, 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\nprintf "stop this commit\\n" >&2\nexit 1\n', { mode: 0o755 });
    const failed = update();
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr.toString()).toContain('stop this commit');
    expect(git('rev-parse', 'HEAD')).toBe(before);
    expect(git('status', '--porcelain')).toBe('');
    expect(readFileSync(lock, 'utf8')).toBe(text);
    rmSync(hook);
    const retried = update();
    expect(retried.exitCode, retried.stderr.toString()).toBe(0);
    expect(git('rev-list', '--count', `${before}..HEAD`)).toBe('1');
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
});
