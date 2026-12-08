import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  CYCLE_ROOTS,
  cycleEdgesOf,
  importCycleViolations,
  IMPORT_CYCLE_LIST,
  readCycleList,
  renderCycleList,
} from '../scripts/check/architecture/import-cycles.js';
import type { ArchitectureViolation } from '../scripts/check/architecture/violation.js';

/**
 * The import graph's ratchet (madarch-56a80): an edge that stands inside a runtime cycle must be written in
 * `.architecture/import-cycles.json`, an entry whose cycle was broken must leave it, and the two kinds of edge — a
 * static import and a literal dynamic one — are held apart. Every case plants one edge in a throwaway module tree and
 * reads the check's own answer: the rule, the module and the line.
 *
 * The fixture is the smallest tree that can hold a cycle: two modules importing each other. What each case adds is the
 * one thing it is about.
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

describe('the import-cycles ratchet', () => {
  test('an edge inside a runtime cycle the list does not hold is refused, by its own line', () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", 'export const b = a;');
    accepted([]);
    expect(reported(importCycleViolations(ROOT))).toEqual([
      'import-cycles src/a.ts:1 src/b.ts (runtime)',
      'import-cycles src/b.ts:1 src/a.ts (runtime)',
    ]);
  });

  test('the same tree passes when the list holds both edges', () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", 'export const b = a;');
    accepted([{ from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' }, { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' }]);
    expect(importCycleViolations(ROOT)).toEqual([]);
    expect(cycleEdgesOf(ROOT).map((edge) => `${edge.from} ${edge.to} ${edge.kind}`).sort()).toEqual([
      'src/a.ts src/b.ts runtime',
      'src/b.ts src/a.ts runtime',
    ]);
  });

  test('the rule reads the engine, the plugins and the wiki, and nothing else', () => {
    expect(CYCLE_ROOTS).toEqual(['src', 'plugins', 'wiki/app/src']);
  });

  test('a cycle that only deferred edges close is no runtime cycle', () => {
    module('src/a.ts', "export async function later() { return await import('./b.js'); }", 'export const a = 1;');
    module('src/b.ts', "export async function later() { return await import('./a.js'); }", 'export const b = 1;');
    accepted([]);
    expect(cycleEdgesOf(ROOT)).toEqual([]);
    expect(importCycleViolations(ROOT)).toEqual([]);
  });

  test('a third module joining the group is refused by the edge that joined it', () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", "import { c } from './c.js';", 'export const b = a + c;');
    module('src/c.ts', "import { a } from './a.js';", 'export const c = a;');
    accepted([{ from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' }, { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' }]);
    expect(reported(importCycleViolations(ROOT))).toEqual([
      'import-cycles src/b.ts:2 src/c.ts (runtime)',
      'import-cycles src/c.ts:1 src/a.ts (runtime)',
    ]);
  });

  test('a deferred edge is its own entry, never the runtime one it shares a direction with', () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", "export async function later() { return await import('./a.js'); }", 'export const b = a;');
    accepted([{ from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' }, { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' }]);
    expect(reported(importCycleViolations(ROOT))).toEqual(['import-cycles src/b.ts:2 src/a.ts (deferred)']);
    accepted([
      { from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' },
      { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' },
      { from: 'src/b.ts', to: 'src/a.ts', kind: 'deferred' },
    ]);
    expect(importCycleViolations(ROOT)).toEqual([]);
  });

  test('a type-only import closes no runtime cycle, and the list is empty', () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import type { a } from './a.js';", 'export const b = 1;');
    accepted([]);
    expect(cycleEdgesOf(ROOT).filter((edge) => edge.kind === 'runtime' && edge.from === 'src/b.ts')).toEqual([]);
    expect(importCycleViolations(ROOT)).toEqual([]);
  });

  test('an entry whose cycle was broken is refused until it leaves the list', () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', 'export const b = 1;');
    accepted([{ from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' }, { from: 'src/b.ts', to: 'src/a.ts', kind: 'runtime' }]);
    expect(reported(importCycleViolations(ROOT))).toEqual([
      `import-cycles ${IMPORT_CYCLE_LIST}:1 src/a.ts → src/b.ts (runtime)`,
      `import-cycles ${IMPORT_CYCLE_LIST}:1 src/b.ts → src/a.ts (runtime)`,
    ]);
  });

  test('two groups of different sizes are told apart, and an edge between them is a cycle edge of neither', () => {
    module('src/x.ts', "import { y } from './y.js';", "import { p } from './p.js';", 'export const x = y + p;');
    module('src/y.ts', "import { z } from './z.js';", 'export const y = z;');
    module('src/z.ts', "import { x } from './x.js';", 'export const z = x;');
    module('src/p.ts', "import { q } from './q.js';", 'export const p = q;');
    module('src/q.ts', "import { p } from './p.js';", 'export const q = p;');
    module('src/chain.ts', "import { x } from './x.js';", 'export const chain = x;');
    expect(cycleEdgesOf(ROOT).map((edge) => `${edge.from} → ${edge.to} ${edge.kind}`)).toEqual([
      'src/p.ts → src/q.ts runtime',
      'src/q.ts → src/p.ts runtime',
      'src/x.ts → src/y.ts runtime',
      'src/y.ts → src/z.ts runtime',
      'src/z.ts → src/x.ts runtime',
    ]);
  });

  test('an entry that names no kind is refused by its own line', () => {
    module('src/a.ts', "import { b } from './b.js';", 'export const a = b;');
    module('src/b.ts', "import { a } from './a.js';", 'export const b = a;');
    mkdirSync(join(ROOT, '.architecture'), { recursive: true });
    writeFileSync(join(ROOT, IMPORT_CYCLE_LIST), `${JSON.stringify([{ from: 'src/a.ts', to: 'src/b.ts', kind: 'runtime' }, { from: 'src/b.ts', to: 'src/a.ts', kind: 'type' }], null, 2)}\n`);
    expect(reported(importCycleViolations(ROOT))).toEqual([
      `import-cycles ${IMPORT_CYCLE_LIST}:1 ${IMPORT_CYCLE_LIST}:2: an entry is { "from": "<module>", "to": "<module>", "kind": "runtime" | "deferred" }`,
    ]);
  });

  test('a list that is not an array is refused, and so is one that is not JSON', () => {
    module('src/a.ts', 'export const a = 1;');
    mkdirSync(join(ROOT, '.architecture'), { recursive: true });
    writeFileSync(join(ROOT, IMPORT_CYCLE_LIST), '{"from":"src/a.ts"}\n');
    expect(reported(importCycleViolations(ROOT))).toEqual([
      `import-cycles ${IMPORT_CYCLE_LIST}:1 ${IMPORT_CYCLE_LIST}:1: the list of accepted import-cycle edges is an array of { from, to, kind }`,
    ]);
    writeFileSync(join(ROOT, IMPORT_CYCLE_LIST), 'not json');
    expect(reported(importCycleViolations(ROOT))[0]).toStartWith(`import-cycles ${IMPORT_CYCLE_LIST}:1 ${IMPORT_CYCLE_LIST}:1: the list of accepted import-cycle edges is not JSON: `);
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

  test('a missing list is refused by name rather than read as empty', () => {
    module('src/a.ts', 'export const a = 1;');
    expect(reported(importCycleViolations(ROOT))).toEqual([`import-cycles ${IMPORT_CYCLE_LIST}:1 ${IMPORT_CYCLE_LIST}:1: the list of accepted import-cycle edges is missing; write the edges the import graph holds into it`]);
    expect(readCycleList(ROOT).ok).toBe(false);
  });
});
