import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

/**
 * The initialization a fresh process pays (madarch-56a80): importing the modules that once stood at the far ends of a
 * 41-module runtime cycle must not read a binding before its own imports have run.
 *
 * The audit of 2026-12-07 imported `src/knowledge/product.ts` in a new Bun process and the process died with
 * `Cannot access 'AGENT_QUESTION_TEXT' before initialization`; importing `src/graph/agent-journal.ts` first died the
 * same way about `AGENT_JOURNAL_PERMISSIONS`. Both are read at module initialization, and both were reached through the
 * cycle the journal's vocabulary and the stage declarations closed over the graph store and the fill.
 *
 * A case here runs a real program of its own — `bun <entry>` — because that is the only way to see the defect: a
 * second import inside this test's already warmed process answers from the module cache and reads nothing again. Each
 * case states its modules as static imports, in the order it names, so the program's own initialization is the
 * question.
 */

const REPOSITORY = resolve(import.meta.dir, '..');
const MODULES = ['src/knowledge/product.ts', 'src/graph/agent-journal.ts'] as const;

/** Runs one program that imports the modules named, in that order, and answers what the process wrote. */
function importInNewProcess(modules: readonly string[]): string {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-import-order-'));
  try {
    const entry = join(folder, 'entry.ts');
    writeFileSync(entry, `${modules.map((module) => `import ${JSON.stringify(relative(folder, join(REPOSITORY, module)).split('\\').join('/'))};`).join('\n')}\nconsole.log('imported');\n`);
    return execFileSync(process.execPath, [entry], { cwd: REPOSITORY, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

describe('a fresh process imports the cycle\'s ends', () => {
  test('each module alone', () => {
    for (const module of MODULES) expect(importInNewProcess([module]).trim()).toBe('imported');
  }, 60_000);

  test('both modules, in either order', () => {
    expect(importInNewProcess(MODULES).trim()).toBe('imported');
    expect(importInNewProcess([...MODULES].reverse()).trim()).toBe('imported');
  }, 60_000);
});
