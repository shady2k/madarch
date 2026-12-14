import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { productFileReaderViolations } from '../scripts/check/architecture/product-file-readers.js';
import { architectureCheck, architectureCheckPasses, architectureProblemLines } from '../scripts/check/architecture/check.js';

const REPOSITORY = resolve(import.meta.dir, '..');
const LIVE_FILES = [
  'src/graph/manifest-publication.ts',
  'src/product/manifest.ts',
  'src/product/manifest/kinds.ts',
  'src/product/manifest/catalog-yaml.ts',
  'src/product/manifest/workflows.ts',
  'src/product/manifest/fill-config.ts',
  'src/product/manifest/paths.ts',
  'src/plugin/product-files.ts',
  'src/plugin/manifest-source.ts',
  'src/plugin/lock.ts',
  'src/plugin/authored-import-source.ts',
  'src/plugin/closure.ts',
  'src/plugin/repository-snapshot.ts',
  'src/page-contract/template.ts',
  'src/product/manifest-watch.ts',
  'src/product/daemon.ts',
  'src/product/daemon-fills.ts',
  'src/knowledge/product.ts',
  'src/server/http.ts',
  'src/product/identity.ts',
  'src/product/store.ts',
  'src/product/list.ts',
  'src/product/lifecycle.ts',
  'src/knowledge/seed.ts',
  'src/knowledge/catalog-assets.ts',
  'src/product-wiki/manifestless.ts',
];

function fixture(overlays: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'madarch-reader-rule-'));
  for (const file of new Set([...LIVE_FILES, ...Object.keys(overlays)])) {
    const original = readFileSync(join(REPOSITORY, file), 'utf8');
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), overlays[file] ?? original);
  }
  mkdirSync(join(root, '.architecture'));
  writeFileSync(join(root, '.architecture/violations.json'), '[]');
  return root;
}

test('the wired gate reports catalogue reads across src and enforces every allowance scope', async () => {
  const source = 'src/server/knowledge.ts';
  const structured = { [source]: [
    "import { readKinds, writeCatalogueLanguage } from '../product/manifest/kinds.js';",
    "import { parseCatalogYaml } from '../product/manifest/catalog-yaml.js';",
    "import type { ProductLocation } from '../product/manifest.js';",
    "import type { SnapshotReader } from '../plugin/repository-snapshot.js';",
    "import { execFileSync } from 'node:child_process';",
    "import { existsSync as probe, lstatSync, readFileSync as read, openSync, statSync } from 'node:fs';",
    "import { join, resolve } from 'node:path';",
    "import { parseDocument } from 'yaml';",
    "const first = readKinds; const second = first;",
    "function paths(dir: string, productFolder: string, product: ProductLocation, snapshot: SnapshotReader) {",
    "  second(dir); writeCatalogueLanguage(dir, 'en'); parseCatalogYaml('title: Fixture');",
    "  probe(join(dir, 'madarch', 'plugins.lock'));",
    "  statSync(resolve(dir, 'templates', 'source.yaml'));",
    "  const paths = [join(dir, 'madarch', 'catalog.yaml')]; paths.find(file => lstatSync(file));",
    "  openSync(join(product.folder, 'notes')); read(join(productFolder, 'notes'));",
    "  Bun.file(join(dir, 'madarch', 'catalog.yaml')).text(); Bun.YAML.parse('title: Fixture');",
    "  parseDocument('title: Fixture'); snapshot.readText('workspace.yaml');",
    "  execFileSync('git', ['show', 'HEAD:workspace.yaml']);",
    "}",
  ].join('\n') };
  const checks: Record<string, [string, readonly string[]]> = {
    'src/product/lifecycle.ts': ["import { prepareWorkspaceRename, prepareWorkspaceRepositoryAddition, repositoryAdditionConflict, workspaceOwnsCheckout, bootstrapProduct, updateProductCatalogue } from './manifest.js';", ['prepareWorkspaceRename', 'prepareWorkspaceRepositoryAddition', 'repositoryAdditionConflict', 'workspaceOwnsCheckout', 'bootstrapProduct', 'updateProductCatalogue']],
    'src/knowledge/seed.ts': ["import { existingStarterCatalogue as check } from '../product/manifest.js';", ['existingStarterCatalogue']],
    'src/product/manifest-watch.ts': ["import { validateProductManifests as check } from '../graph/manifest-publication.js';", ['validateProductManifests']],
    'src/product/daemon.ts': ["import { validateProductManifests as check } from '../graph/manifest-publication.js';", ['validateProductManifests']],
    'src/product/daemon-fills.ts': ["import { publishValidatedManifests as check } from '../graph/manifest-publication.js';", ['publishValidatedManifests']],
    'src/knowledge/product.ts': ["import { validateProductManifests, publishValidatedManifests } from '../graph/manifest-publication.js'; import { existsSync as probe } from 'node:fs';", ['validateProductManifests', 'publishValidatedManifests', 'filesystem:existsSync']],
    'src/product/identity.ts': ["import { existsSync as check } from 'node:fs';", ['filesystem:existsSync']],
    'src/product/store.ts': ["import { existsSync as check } from 'node:fs';", ['filesystem:existsSync']],
    'src/product/list.ts': ["import { statSync as check } from 'node:fs';", ['filesystem:statSync']],
    'src/product-wiki/manifestless.ts': ['const wrapped = { touch: lstatSync };', ['filesystem:lstatSync']],
    'src/server/http.ts': ["import { statSync as check } from 'node:fs';", ['filesystem:statSync']],
    'src/plugin/authored-import-source.ts': ['', ['parser-call:yaml:parseDocument']],
    'src/plugin/closure.ts': ['', ['parser-call:yaml:parseDocument']],
    'src/knowledge/catalog-assets.ts': ['', ['parseCatalogYaml']],
  };
  const overlays = Object.fromEntries(Object.entries(checks).map(([file, [imports, names]]) => {
    const specificCalls: Record<string, string> = {
      parseCatalogYaml: "parseCatalogYaml('fixture')",
      'parser-call:yaml:parseDocument': "parseDocument('fixture')",
    };
    if (file === 'src/product-wiki/manifestless.ts') specificCalls['filesystem:lstatSync'] = "wrapped.touch('workspace.yaml')";
    const calls = names.map(name => specificCalls[name] ?? (name === 'filesystem:existsSync' && names.length > 1
      ? "probe('madarch/catalog.yaml')" : (names.length > 1 ? name : 'check') + "('workspace.yaml')"));
    const original = readFileSync(join(REPOSITORY, file), 'utf8');
    const bindings = names.length === 1 || file === 'src/knowledge/product.ts' ? imports : '';
    return [file, original + '\n' + bindings + '\nfunction outsideAllowedScope() { ' + calls.join('; ') + '; }\n'];
  }));
  const root = fixture({
    ...structured,
    ...overlays,
    'src/operations/fill.ts': "export { readKinds as resolveRawCatalogue } from '../product/manifest/kinds.js';",
    'src/server/operations.ts': [
      "import { readKinds as direct } from '../product/manifest/kinds.js';",
      "import { resolveRawCatalogue as indirect } from '../operations/fill.js';",
      "import { type readProduct } from '../product/manifest.js';",
      "import { readPublishedManifest } from '../graph/manifest-publication.js';",
      "direct('/product');",
      "indirect('/product');",
      "await readPublishedManifest(null);",
    ].join('\n'),
    'src/product/fill-stages.ts': [
      "import { existsSync as exists, lstatSync } from 'node:fs';",
      "import { PLUGINS_LOCK_FILE } from '../plugin/lock.js';",
      "import { join } from 'node:path';",
      "exists(join('/fixture', PLUGINS_LOCK_FILE));",
      "lstatSync('templates/nested/table.yaml');",
    ].join('\n'),
    'src/plugin/file-reads.ts': [
      "import * as fs from 'node:fs';",
      "import { MANIFEST_FILE } from '../product/manifest.js';",
      "fs.statSync(MANIFEST_FILE);",
      "fs.statSync('repos/library/.git');",
      "import { resolve } from 'node:path';",
      "function readControl(productRoot: string) { return fs.readFileSync(resolve(productRoot, '.madarch', 'fill', 'control.json')); }",
    ].join('\n'),
  });
  try {
    writeFileSync(join(root, '.architecture/violations.json'), JSON.stringify([
      { rule: 'product-file-readers', file: 'src/server/operations.ts', symbol: 'removed reader' },
    ]));
    const report = await architectureCheck({ root, rules: ['product-file-readers'] });
    const findings = report.found;
    expect(architectureCheckPasses(report)).toBe(false);
    expect(report.comparison.stale).toHaveLength(1);
    expect(architectureProblemLines(report).some(line => line.includes(join(root, 'src/operations/fill.ts') + ':1: product-file-readers:'))).toBe(true);
    expect(findings.filter(row => row.file === 'src/operations/fill.ts' || row.file === 'src/server/operations.ts'))
      .toEqual(expect.arrayContaining([
        { rule: 'product-file-readers', file: 'src/operations/fill.ts', line: 1, symbol: 'dependency:src/product/manifest/kinds.ts:readKinds' },
        { rule: 'product-file-readers', file: 'src/server/operations.ts', line: 1, symbol: 'dependency:src/product/manifest/kinds.ts:readKinds' },
        { rule: 'product-file-readers', file: 'src/server/operations.ts', line: 5, symbol: 'call:src/product/manifest/kinds.ts:readKinds' },
      ]));
    expect(findings.filter(row => ['src/plugin/file-reads.ts', 'src/product/fill-stages.ts'].includes(row.file))).toEqual([
      { rule: 'product-file-readers', file: 'src/plugin/file-reads.ts', line: 3, symbol: 'filesystem:statSync' },
      { rule: 'product-file-readers', file: 'src/product/fill-stages.ts', line: 4, symbol: 'filesystem:existsSync' },
      { rule: 'product-file-readers', file: 'src/product/fill-stages.ts', line: 5, symbol: 'filesystem:lstatSync' },
    ]);
    const symbols = findings.filter(row => row.file === source).map(row => row.symbol);
    expect(symbols).toEqual(expect.arrayContaining([
      'call:src/product/manifest/kinds.ts:readKinds',
      'dependency:src/product/manifest/kinds.ts:writeCatalogueLanguage',
      'dependency:src/product/manifest/catalog-yaml.ts:parseCatalogYaml',
      'call:src/product/manifest/kinds.ts:writeCatalogueLanguage',
      'call:src/product/manifest/catalog-yaml.ts:parseCatalogYaml',
      'call:src/plugin/repository-snapshot.ts:readText',
      'filesystem:existsSync', 'filesystem:statSync', 'filesystem:lstatSync', 'filesystem:readFileSync', 'filesystem:openSync',
      'filesystem:Bun.file', 'parser-call:bun:parse', 'parser-call:yaml:parseDocument', 'git:file-text',
    ]));
    for (const [file, [, names]] of Object.entries(checks)) {
      const outside = overlays[file]!.split('\n').findIndex(line => line.startsWith('function outsideAllowedScope')) + 1;
      for (const name of names) expect(findings.some(row =>
        row.file === file && row.line === outside && (row.symbol === name || row.symbol?.endsWith(':' + name)))).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fails loudly when a live catalogue declaration disappears', () => {
  const file = 'src/product/manifest/paths.ts';
  const root = fixture({
    [file]: readFileSync(join(REPOSITORY, file), 'utf8').replace('PRODUCT_TEMPLATES_FOLDER', 'MOVED_TEMPLATES_FOLDER'),
  });
  try {
    expect(() => productFileReaderViolations(root)).toThrow(join(root, file) + ':1: product-file-readers path constant does not resolve to a literal: PRODUCT_TEMPLATES_FOLDER');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects private entries in the reader catalogue', () => {
  const file = 'src/product/manifest/catalog-yaml.ts';
  const original = readFileSync(join(REPOSITORY, file), 'utf8');
  const root = fixture({ [file]: original.replace('export function parseCatalogYaml', 'function parseCatalogYaml') });
  try {
    expect(() => productFileReaderViolations(root)).toThrow('catalogue symbol is not exported: parseCatalogYaml');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
