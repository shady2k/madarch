/**
 * What the wiki reads from the product repository before it draws anything
 * (decision 0029; the vertical's shared formats, sections 1 and 2): the kinds
 * manifest, the starter set `madarch init` seeds and a product's own template
 * files. A refusal names the file and the line; nothing is dropped without being said.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KIND_FIELDS, homeKind, parseKinds, readKinds } from '../src/product/manifest/kinds.js';
import { STARTER_FILES } from '../src/knowledge/seed.js';
import { CATALOG_KIND_FILES } from '../src/knowledge/catalog-starter.js';
import { BUNDLED_PLUGINS } from '../src/plugin/bundled.js';
import { byCodePoint } from '../src/model/order.js';
import { createDraft } from '../src/product/draft.js';
import { manifestWithRepo, productEntityOf, readProductLocation } from '../src/product/manifest.js';
import { gitEnv } from './git-env.js';

const folders: string[] = [];
function scratch(): string {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-knowledge-parse-'));
  folders.push(folder);
  return folder;
}
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe('the kinds manifest', () => {
  test('a manifest is read into its kinds, with the home the first kind that is one file', () => {
    const root = scratch();
    const manifest = parseKinds([
      'kinds:',
      '  domain: { source: markdown, folder: docs/domains }',
      '  product: { source: markdown, file: docs/product.md }',
      '  code.thing:',
      '    source: graph',
      '    title: name',
      '    attributes: [name, language]',
      '    relations:',
      '      - { type: code.contains, to: "code.package:{span.path|dirname}" }',
      '',
    ].join('\n'), 'madarch/catalog.yaml', root);
    expect(manifest.findings).toEqual([]);
    expect([...manifest.kinds.keys()]).toEqual(['domain', 'product', 'code.thing']);
    expect(manifest.kinds.get('code.thing')).toMatchObject({ source: 'graph', title: 'name', attributes: ['name', 'language'], relations: [{ type: 'code.contains', to: 'code.package:{span.path|dirname}' }] });
    expect(manifest.kinds.get('domain')!.title).toBe('label');
    expect(homeKind(manifest)!.name).toBe('product');
  });

  test('every mistake is a finding with the file and the line, and the other kinds still stand', () => {
    const root = scratch();
    const text = [
      'kinds:', // 1
      '  good: { source: graph }', // 2
      '  nosource: { }', // 3
      '  both: { source: markdown, file: a.md, folder: b }', // 4
      '  neither: { source: markdown }', // 5
      '  stray: { source: graph, colour: red }', // 6
      '  graphfolder: { source: graph, folder: docs }', // 7
      'extra: 1', // 8
    ].join('\n');
    const manifest = parseKinds(text, 'madarch/catalog.yaml', root);
    expect([...manifest.kinds.keys()]).toEqual(['good']);
    expect(manifest.findings.map((finding) => [finding.line, finding.message])).toEqual([
      [8, '"extra" is not a field of the manifest: the manifest holds "kinds", "edges", "plugins", "groups", "purposes", "documents", "roles", "problems", "properties", "catalog", "mapping", "language", "diagram", "values" and "journal"'],
      [3, 'kind "nosource": "source" is "graph", "markdown" or "document", got undefined'],
      [4, 'kind "both": a markdown kind names exactly one of "folder" (many entities) and "file" (one entity)'],
      [5, 'kind "neither": a markdown kind names exactly one of "folder" (many entities) and "file" (one entity)'],
      // The fields are the parser's own list, so a field the manifest gains is expected here without a second edit.
      [6, `kind "stray": "colour" is not a field of a kind: the fields are ${KIND_FIELDS.join(', ')}`],
      [7, 'kind "graphfolder": a graph kind has no "folder" or "file": its entities come from the graph'],
    ]);
    expect(manifest.findings.every((finding) => finding.file === 'madarch/catalog.yaml')).toBe(true);
  });

  test('YAML that does not parse is one finding at its line, and no kind is guessed', () => {
    const manifest = parseKinds('kinds:\n  a: [unclosed\n', 'madarch/catalog.yaml', scratch());
    expect(manifest.kinds.size).toBe(0);
    expect(manifest.findings).toHaveLength(1);
    expect(manifest.findings[0]!.line).toBeGreaterThanOrEqual(2);
  });

  test('a product with no manifest is absent, not broken', () => {
    expect(readKinds(scratch())).toMatchObject({ present: false });
  });
});

describe('the starter set madarch init seeds', () => {
  test('the startup home states the manifest name under its stable identity, never README text', () => {
    const home = scratch();
    const draft = createDraft({ home, name: 'sample', gitEnv: gitEnv({ GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' }) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const fields = ['title', 'body', 'body_line', 'file', 'relates', 'sources', 'statements', 'digest', 'producer', 'links', 'findings', 'ungrounded'].map((name) => ({ name }));
    const manifest = { home: { name: 'product', key: ['slug'], source: 'graph', fields } };
    const identity = readProductLocation(draft.folder);
    if (!identity.ok) throw new Error(identity.message);
    const empty = productEntityOf(identity.product, manifest, 'fixture-commit');
    // The key is the product's stable identity; the value is the manifest name, and the description stays unwritten.
    expect(empty).toMatchObject({ kind: 'product', key: { slug: draft.id }, values: { title: 'sample' } });
    expect(empty?.values).not.toHaveProperty('body');
    const repository = join(draft.folder, 'repos', 'library');
    mkdirSync(repository, { recursive: true });
    writeFileSync(join(draft.folder, 'workspace.yaml'), manifestWithRepo(readFileSync(join(draft.folder, 'workspace.yaml'), 'utf8'), { name: 'library', linked: true }));
    writeFileSync(join(repository, 'README.md'), '# Library\n\nA library for readers.\n');
    const readme = productEntityOf(identity.product, manifest, 'fixture-commit');
    expect(readme).toMatchObject({ key: empty!.key, values: { title: 'sample' } });
    expect(JSON.stringify(readme?.values)).not.toContain('A library for readers.');
    expect(productEntityOf(identity.product, { home: { ...manifest.home, fields: [{ name: 'title' }] } }, 'fixture-commit')?.values).toEqual({ title: 'sample' });
    expect(readme?.evidence).toEqual([{ repository: draft.folder, path: '.', lineStart: 1, lineEnd: 1, commit: 'fixture-commit' }]);
  });

  test('a new product holds the manifest and the starter templates, the manifest reads without a finding and the authored starter files match their packaged content', async () => {
    const home = scratch();
    const draft = createDraft({ home, name: 'seeded', gitEnv: gitEnv({ GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' }) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    // The starter set is the manifest, the kinds, the plugins' files and the workflow: a page is the product's own
    // template under `templates/` (decision 0036, section 6), and the engine ships none.
    expect(STARTER_FILES.map((file) => file.path).sort(byCodePoint)).toEqual(['madarch/catalog.yaml', ...Object.values(CATALOG_KIND_FILES).map((path) => `madarch/kinds/${path}`), 'madarch/plugins.lock', 'madarch/workflows.yaml',
      'templates/catalogue-code-column.yaml', 'templates/catalogue-code-database.yaml', 'templates/catalogue-code-file.yaml', 'templates/catalogue-code-index.yaml', 'templates/catalogue-code-table.yaml', 'templates/catalogue-entity.yaml', 'templates/catalogue.yaml',
      'templates/code-column.yaml', 'templates/code-contract.yaml', 'templates/code-database.yaml', 'templates/code-directory.yaml', 'templates/code-file.yaml', 'templates/code-index.yaml', 'templates/code-operation.yaml', 'templates/code-repository.yaml', 'templates/code-route.yaml', 'templates/code-symbol.yaml', 'templates/code-table.yaml', 'templates/code-trigger.yaml', 'templates/document.yaml', 'templates/source-evidence.yaml', 'templates/source.yaml',
      'templates/entity.yaml', 'templates/glossary.yaml', 'templates/home.yaml', 'templates/logs.yaml', 'templates/prepare.yaml', 'templates/problems.yaml', 'templates/run.yaml', 'templates/runs.yaml', 'templates/search.yaml', 'templates/settings.yaml', 'templates/sources.yaml', 'templates/text.yaml',
      'templates/catalogue-native-task.yaml', 'templates/milestone.yaml', 'templates/native-task.yaml',
      ...BUNDLED_PLUGINS.flatMap((plugin) => plugin.files.map((file) => `${plugin.folder}/${file.path}`))].sort(byCodePoint));
    for (const file of STARTER_FILES) {
      if (file.bytes !== undefined) expect(readFileSync(join(draft.folder, file.path))).toEqual(Buffer.from(file.bytes));
      else expect(readFileSync(join(draft.folder, file.path), 'utf8')).toBe(file.content);
    }
    const read = readKinds(draft.folder);
    if (!read.present) throw new Error('the seeded manifest is absent');
    expect(read.manifest.findings).toEqual([]);
    expect([...read.manifest.kinds.keys()]).toEqual(expect.arrayContaining(['product', 'domain']));
    expect([...read.manifest.kinds.keys()]).toEqual(expect.arrayContaining(['doc.use-case', 'doc.rule', 'doc.decision', 'doc.term', 'code.service', 'code.module', 'code.file', 'code.symbol', 'code.route', 'code.table', 'code.env-var', 'code.ci-job', 'code.test-case']));
    expect(homeKind(read.manifest)?.name).toBe('product');
    expect(read.manifest.kinds.get('product')?.source).toBe('graph');
    // A graph kind's `terms` are its producer's input selectors: the starter names the TypeScript sources db-schema
    // reads, so a product made from the delivered catalogue plans its database units without a pattern a test or a
    // person writes (ALX-2681: an empty selector list is no database fact). A sample under a test or fixture folder
    // is no service's schema, and none is read by default.
    for (const name of ['code.database', 'code.table', 'code.column', 'code.index', 'code.trigger']) {
      expect(read.manifest.kinds.get(name)?.terms).toEqual(['src/**/*.ts', 'src/**/*.tsx']);
    }

  }, 60_000);

  test('the starter files carry no engine page: they are the product\'s own text, committed with the draft', () => {
    const home = scratch();
    const draft = createDraft({ home, name: 'committed', gitEnv: gitEnv({ GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' }) });
    if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
    const tracked = Bun.spawnSync(['git', 'ls-files'], { cwd: draft.folder, env: gitEnv() }).stdout.toString().split('\n');
    for (const file of STARTER_FILES) expect(tracked).toContain(file.path);
  });
});
