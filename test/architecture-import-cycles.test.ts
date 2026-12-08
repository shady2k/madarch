import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  CYCLE_ROOTS,
  cycleEdgesOf,
  resolvedImportGraph,
  importCycleViolations,
  IMPORT_CYCLE_LIST,
  projectAliases,
  readCycleList,
  renderCycleList,
} from '../scripts/check/architecture/import-cycles.js';
import type { ArchitectureViolation } from '../scripts/check/architecture/violation.js';

/**
 * The import graph's ratchet (madarch-56a80): an edge that stands inside a cycle must be written in
 * `.architecture/import-cycles.json`, an entry whose cycle was broken must leave it, and the two kinds of edge — a
 * static import and a literal dynamic one — are held apart. Every case plants one edge in a throwaway module tree and
 * reads the check's own answer: the rule, the module and the line.
 *
 * The graph is dependency-cruiser's, so the cases are real modules on disk rather than a set of specifiers: a cycle is
 * found the way the project's own resolver reads the files — through a relative specifier spelled `.js`, through the
 * wiki app's `@/` alias, and through a module that imports itself. What each case adds is the one thing it is about.
 */

const ROOT = mkdtempSync(join(tmpdir(), 'madarch-import-cycles-'));
afterEach(() => rmSync(ROOT, { recursive: true, force: true }));

/** Writes one module of the fixture; the tree is replaced however many times a case needs. */
function module(path: string, ...lines: readonly string[]): void {
  const file = join(ROOT, path);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `${lines.join('\n')}\n`);
}

/** Writes the accepted list, as the check reads it. */
function accepted(edges: readonly { from: string; to: string; kind: 'runtime' | 'deferred' }[]): void {
  mkdirSync(join(ROOT, '.architecture'), { recursive: true });
  writeFileSync(join(ROOT, IMPORT_CYCLE_LIST), renderCycleList(edges));
}

/** What the check says, as the pair (module, line) and the edge it names, in the order it reports them. */
function reported(violations: readonly ArchitectureViolation[]): readonly string[] {
  return violations.map((violation) => `${violation.rule} ${violation.file}:${violation.line} ${violation.symbol ?? ''}`);
}

/** The edges the graph holds inside its cycles, as the list writes them. */
async function found(): Promise<string[]> {
  return (await cycleEdgesOf(ROOT)).map((edge) => `${edge.from} ${edge.to} ${edge.kind}`);
}

describe('the import-cycles ratchet', () => {
  test('an edge inside a runtime cycle the list does not hold is refused, by its own line', async () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", 'export const b = a;');
    accepted([]);
    expect(reported(await importCycleViolations(ROOT))).toEqual([
      'import-cycles src/a.ts:1 src/b.ts (runtime)',
      'import-cycles src/b.ts:1 src/a.ts (runtime)',
    ]);
  });

  test('the same tree passes when the list holds both edges', async () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", 'export const b = a;');
    accepted([{ from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' }, { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' }]);
    expect(await importCycleViolations(ROOT)).toEqual([]);
    expect((await found()).sort()).toEqual(['src/a.ts src/b.ts runtime', 'src/b.ts src/a.ts runtime']);
  });

  test('the rule reads the engine, the plugins and the wiki, and nothing else', () => {
    expect(CYCLE_ROOTS).toEqual(['src', 'plugins', 'wiki/app/src']);
  });

  test('a module that imports itself stands inside a cycle of its own, and that edge is refused', async () => {
    module('src/self.ts', "import { itself } from './self.js';", 'export const itself = 1;');
    accepted([]);
    expect(await found()).toEqual(['src/self.ts src/self.ts runtime']);
    expect(reported(await importCycleViolations(ROOT))).toEqual(['import-cycles src/self.ts:1 src/self.ts (runtime)']);
  });

  test('two components the wiki app closes through its `@/` alias are a cycle, and the alias is what makes it', async () => {
    module('wiki/app/tsconfig.json', JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }, null, 2));
    module('wiki/app/src/x.ts', "import { y } from '@/y.js';", 'export const x = y;');
    module('wiki/app/src/y.ts', "import { x } from '@/x.js';", 'export const y = x;');
    accepted([]);
    expect(projectAliases(ROOT)).toEqual({ '@': join(ROOT, 'wiki/app/src') });
    expect(reported(await importCycleViolations(ROOT))).toEqual([
      'import-cycles wiki/app/src/x.ts:1 wiki/app/src/y.ts (runtime)',
      'import-cycles wiki/app/src/y.ts:1 wiki/app/src/x.ts (runtime)',
    ]);
    // Without the tsconfig that states the alias, neither import names a module of the graph: no edge, no cycle.
    rmSync(join(ROOT, 'wiki/app/tsconfig.json'));
    expect(await found()).toEqual([]);
    expect(await importCycleViolations(ROOT)).toEqual([]);
  });

  test('the two edges that join two groups make one cycle, and neither is accepted', async () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", "import { c } from './c.js';", 'export const b = a + c;');
    module('src/c.ts', "import { d } from './d.js';", 'export const c = d;');
    module('src/d.ts', "import { c } from './c.js';", "import { a } from './a.js';", 'export const d = c + a;');
    accepted([
      { from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' },
      { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' },
      { from: 'src/c.ts', to: 'src/d.ts', kind: 'runtime' },
      { from: 'src/d.ts', to: 'src/c.ts', kind: 'runtime' },
    ]);
    expect(reported(await importCycleViolations(ROOT))).toEqual([
      'import-cycles src/b.ts:2 src/c.ts (runtime)',
      'import-cycles src/d.ts:2 src/a.ts (runtime)',
    ]);
  });

  test('a cycle that only deferred edges close is a cycle too, and its edges are refused', async () => {
    module('src/a.ts', "export const a = 1;", "export async function later() { return await import('./b.js'); }");
    module('src/b.ts', "export const b = 1;", "export async function later() { return await import('./a.js'); }");
    accepted([]);
    expect((await found()).sort()).toEqual(['src/a.ts src/b.ts deferred', 'src/b.ts src/a.ts deferred']);
    expect(reported(await importCycleViolations(ROOT))).toEqual([
      'import-cycles src/a.ts:2 src/b.ts (deferred)',
      'import-cycles src/b.ts:2 src/a.ts (deferred)',
    ]);
    accepted([
      { from: 'src/a.ts', to: 'src/b.ts', kind: 'deferred' },
      { from: 'src/b.ts', to: 'src/a.ts', kind: 'deferred' },
    ]);
    expect(await importCycleViolations(ROOT)).toEqual([]);
  });

  test('a deferred edge is its own entry, never the runtime one it shares a direction with', async () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", "export async function later() { return await import('./a.js'); }", 'export const b = a;');
    accepted([{ from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' }, { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' }]);
    expect((await found()).sort()).toEqual([
      'src/a.ts src/b.ts runtime',
      'src/b.ts src/a.ts deferred',
      'src/b.ts src/a.ts runtime',
    ]);
    expect(reported(await importCycleViolations(ROOT))).toEqual(['import-cycles src/b.ts:2 src/a.ts (deferred)']);
    accepted([
      { from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' },
      { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' },
      { from: 'src/b.ts', to: 'src/a.ts', kind: 'deferred' },
    ]);
    expect(await importCycleViolations(ROOT)).toEqual([]);
  });

  test('one edge written twice — an import and a re-export of one module — is one entry, at its first line', async () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", "export { a as again } from './a.js';", 'export const b = a;');
    accepted([]);
    expect(await found()).toEqual(['src/a.ts src/b.ts runtime', 'src/b.ts src/a.ts runtime']);
    expect(reported(await importCycleViolations(ROOT))).toEqual([
      'import-cycles src/a.ts:1 src/b.ts (runtime)',
      'import-cycles src/b.ts:1 src/a.ts (runtime)',
    ]);
  });

  test('a type-only import closes no cycle, and the list stays empty', async () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import type { a } from './a.js';", 'export const b = 1;');
    accepted([]);
    expect(await found()).toEqual([]);
    expect(await importCycleViolations(ROOT)).toEqual([]);
  });

  test('a specifier that names no module of the graph is no edge', async () => {
    module('src/a.ts', "import { b } from './b.js';", "import { test } from 'bun:test';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", "import type { T } from './gone.js';", 'export const b = a;');
    accepted([]);
    expect((await found()).sort()).toEqual(['src/a.ts src/b.ts runtime', 'src/b.ts src/a.ts runtime']);
  });

  test('an entry whose cycle was broken is refused until it leaves the list', async () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', 'export const b = 1;');
    accepted([{ from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' }, { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' }]);
    expect(reported(await importCycleViolations(ROOT))).toEqual([
      `import-cycles ${IMPORT_CYCLE_LIST}:1 src/a.ts → src/b.ts (runtime)`,
      `import-cycles ${IMPORT_CYCLE_LIST}:1 src/b.ts → src/a.ts (runtime)`,
    ]);
  });

  test('two groups of different sizes are told apart, and a chain reaching one of them is no edge of it', async () => {
    module('src/x.ts', "import { y } from './y.js';", "import { p } from './p.js';", 'export const x = y + p;');
    module('src/y.ts', "import { z } from './z.js';", 'export const y = z;');
    module('src/z.ts', "import { x } from './x.js';", 'export const z = x;');
    module('src/p.ts', "import { q } from './q.js';", 'export const p = q;');
    module('src/q.ts', "import { p } from './p.js';", 'export const q = p;');
    module('src/chain.ts', "import { x } from './x.js';", 'export const chain = x;');
    expect((await found()).sort()).toEqual([
      'src/p.ts src/q.ts runtime',
      'src/q.ts src/p.ts runtime',
      'src/x.ts src/y.ts runtime',
      'src/y.ts src/z.ts runtime',
      'src/z.ts src/x.ts runtime',
    ]);
  });

  test('a cycle inside a folder the rule does not read is no cycle of the graph', async () => {
    // The app's build output stands under the wiki's folder and is no source of it: a cycle there is a cycle of files
    // nothing reads as source.
    module('wiki/app/dist/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('wiki/app/dist/b.ts', "import { a } from './a.js';", 'export const b = a;');
    module('wiki/app/src/x.ts', "import { y } from './y.js';", 'export const x = y;');
    module('wiki/app/src/y.ts', 'export const y = 1;');
    accepted([]);
    expect(await found()).toEqual([]);
  });

  test('a module outside the folders the rule reads is no vertex, and its edges are no edges', async () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { back } from '../../test/back.js';", 'export const b = back;');
    module('test/back.ts', "import { b } from '../src/b.js';", 'export const back = b;');
    accepted([]);
    expect(await found()).toEqual([]);
    const graph = await resolvedImportGraph(ROOT);
    expect([...graph.modules].sort()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(graph.resolutions.has('src/b.ts\u0000../../test/back.js')).toBe(false);
  });

  test('a tree that holds none of the folders the rule reads resolves no graph at all', async () => {
    mkdirSync(join(ROOT, 'docs'), { recursive: true });
    writeFileSync(join(ROOT, 'docs', 'readme.md'), 'a tree with no module of the rule\n');
    const graph = await resolvedImportGraph(ROOT);
    expect([...graph.modules]).toEqual([]);
    expect([...graph.resolutions]).toEqual([]);
    expect(await cycleEdgesOf(ROOT)).toEqual([]);
  });

  test('the project\'s aliases are its tsconfigs\' paths, one prefix each, and a pattern no prefix can name is left out', () => {
    module('tsconfig.json', JSON.stringify({
      compilerOptions: {
        paths: {
          'madarch-plugin-sdk': ['./src/plugin-sdk.ts'],
          'two/*/stars': ['./a/*/b/*'],
          'not-a-list': 42,
          'no-target': [],
        },
      },
    }, null, 2));
    module('wiki/app/tsconfig.json', JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }, null, 2));
    expect(projectAliases(ROOT)).toEqual({
      '@': join(ROOT, 'wiki/app', 'src'),
      'madarch-plugin-sdk': join(ROOT, 'src', 'plugin-sdk.ts'),
    });
  });

  test('an entry that names no kind is refused by its own line', async () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", 'export const b = a;');
    mkdirSync(join(ROOT, '.architecture'), { recursive: true });
    writeFileSync(join(ROOT, IMPORT_CYCLE_LIST), `${JSON.stringify([{ from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' }, { from: 'src/b.ts', to: 'src/a.ts', kind: 'type' }], null, 2)}\n`);
    expect(reported(await importCycleViolations(ROOT))).toEqual([
      `import-cycles ${IMPORT_CYCLE_LIST}:1 ${IMPORT_CYCLE_LIST}:2: an entry is { "from": "<module>", "to": "<module>", "kind": "runtime" | "deferred" }`,
    ]);
  });

  test('a list that is not an array is refused, and so is one that is not JSON', async () => {
    module('src/a.ts', 'export const a = 1;');
    mkdirSync(join(ROOT, '.architecture'), { recursive: true });
    writeFileSync(join(ROOT, IMPORT_CYCLE_LIST), '{"from":"src/a.ts"}\n');
    expect(reported(await importCycleViolations(ROOT))).toEqual([
      `import-cycles ${IMPORT_CYCLE_LIST}:1 ${IMPORT_CYCLE_LIST}:1: the list of accepted import-cycle edges is an array of { from, to, kind }`,
    ]);
    writeFileSync(join(ROOT, IMPORT_CYCLE_LIST), 'not json');
    expect(reported(await importCycleViolations(ROOT))[0]).toStartWith(`import-cycles ${IMPORT_CYCLE_LIST}:1 ${IMPORT_CYCLE_LIST}:1: the list of accepted import-cycle edges is not JSON: `);
  });

  test('the list is written in code point order of (from, to, kind), with a final newline', () => {
    expect(renderCycleList([
      { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' },
      { from: 'src/b.ts', to: 'src/a.ts', kind: 'deferred' },
      { from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' },
    ])).toBe(`${JSON.stringify([
      { from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' },
      { from: 'src/b.ts', to: 'src/a.ts', kind: 'deferred' },
      { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' },
    ], null, 2)}\n`);
  });

  test('a missing list is refused by name rather than read as empty', async () => {
    module('src/a.ts', 'export const a = 1;');
    expect(reported(await importCycleViolations(ROOT))).toEqual([`import-cycles ${IMPORT_CYCLE_LIST}:1 ${IMPORT_CYCLE_LIST}:1: the list of accepted import-cycle edges is missing; write the edges the import graph holds into it`]);
    expect(readCycleList(ROOT).ok).toBe(false);
  });
});
