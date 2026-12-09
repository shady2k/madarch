#!/usr/bin/env bun
/**
 * `scripts/slow-matrix.ts` prints the matrix of the `slow-files` job of
 * `.github/workflows/ci.yml` from `test/slow-files.json`: the entries that carry
 * `cases` are its required files, in the list's order. The workflow takes that JSON
 * through `fromJson`, so this script is the one place the required slow jobs are
 * decided — a case here that drifted would either drop a file's blocking coverage
 * or run a file the list does not name as required.
 *
 * The last case runs the script on a fixture tree whose list carries no `cases`:
 * GitHub refuses a matrix whose `include` is empty, so the script must refuse that
 * list itself instead of printing one.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, test } from 'bun:test';
import { parse } from 'yaml';
import { slowMatrix } from '../../scripts/slow-matrix.js';
import { readSlowList, testFiles, type SlowFile, type SlowList } from '../../scripts/run-tests.js';

const SCRIPT = resolve(import.meta.dir, '../../scripts/slow-matrix.ts');
const CI = resolve(import.meta.dir, '../../.github/workflows/ci.yml');
/** The CI workflow, read as data: its `slow-files` matrix is the data this script prints. */
const workflow = () => parse(readFileSync(CI, 'utf8'));
const row = (path: string, cases?: number): SlowFile => ({
  path,
  seconds: 31,
  reason: 'green-slow',
  result: 'green',
  owner: 'madarch-x9a7',
  defect: 'The case drives a real fill.',
  replacement: 'Assert the same answer on the trimmed fixture.',
  exit: 'Remove this entry after a green run at or below 30 seconds.',
  ...(cases === undefined ? {} : { cases }),
});
const list = (files: SlowFile[]): SlowList => ({ version: 1, measuredOn: 'today', files });

test('the matrix is every entry that carries its cases, in list order', () => {
  const third = 'test/c.test.ts';
  expect(slowMatrix(list([row('test/b.test.ts'), row('test/a.test.ts', 2), row(third, 1)]))).toEqual({
    include: [{ file: 'test/a.test.ts', cases: 2 }, { file: third, cases: 1 }],
  });
});

test('the repository list yields a matrix of green listed files and nothing else', () => {
  const root = resolve(import.meta.dir, '../..');
  const slow = readSlowList(root, testFiles(root));
  const matrix = slowMatrix(slow);
  const listed = new Map(slow.files.map(entry => [entry.path, entry]));
  expect(matrix.include.length).toBeGreaterThan(0);
  for (const entry of matrix.include) {
    const listedEntry = listed.get(entry.file);
    expect(listedEntry).toBeDefined();
    expect(listedEntry!.result).toBe('green');
    expect(listedEntry!.cases).toBe(entry.cases);
    expect(Number.isInteger(entry.cases) && entry.cases > 0).toBe(true);
  }
});

test('a list that carries no cases is refused instead of printing an empty matrix', () => {
  const folder = mkdtempSync(join(tmpdir(), 'slow-matrix-'));
  try {
    mkdirSync(join(folder, 'test'), { recursive: true });
    writeFileSync(join(folder, 'test/a.test.ts'), "import { test } from 'bun:test';\ntest('a', () => {});\n");
    const slow = list([{ path: 'test/a.test.ts', seconds: 31, reason: 'green-slow', result: 'green' }]);
    writeFileSync(join(folder, 'test/slow-files.json'), JSON.stringify(slow));
    const result = spawnSync(process.execPath, [SCRIPT], { cwd: folder, encoding: 'utf8' });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('carries no cases');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the workflow takes the slow-files matrix from the plan job, and keeps the case proof', () => {
  const jobs = workflow().jobs;
  expect(jobs['slow-files'].needs).toBe('slow-plan');
  expect(jobs['slow-files'].strategy.matrix).toBe('${{ fromJson(needs.slow-plan.outputs.matrix) }}');
  expect(jobs['slow-plan'].outputs.matrix).toBe('${{ steps.matrix.outputs.matrix }}');
  const step = jobs['slow-plan'].steps.find((entry: { id?: string }) => entry.id === 'matrix');
  expect(step.run).toContain('bun scripts/slow-matrix.ts');
  expect(existsSync(SCRIPT)).toBe(true);
  const runner = jobs['slow-files'].steps.find((entry: { name?: string }) => entry.name === 'Run the complete file and prove its cases ran');
  const run = jobs['slow-files'].steps.map((entry: { run?: string }) => entry.run ?? '').join('\n');
  expect(run).toContain('expect_cases "$log" "$path" "$SLOW_CASES"');
  expect(runner.env.SLOW_FILE).toBe('${{ matrix.file }}');
  expect(runner.env.SLOW_CASES).toBe('${{ matrix.cases }}');
  // The matrix is data a probe may push: it reaches the shell as the step's
  // environment, never as the text the shell is handed.
  expect(run).not.toContain('${{ matrix.');
});

test('the stable test status waits for the plan and for the slow files', () => {
  const jobs = workflow().jobs;
  expect(jobs.test.needs).toContain('slow-plan');
  expect(jobs.test.needs).toContain('slow-files');
  const last = jobs.test.steps.at(-1);
  expect(last.env.SLOW_PLAN_RESULT).toBe('${{ needs.slow-plan.result }}');
  expect(last.run).toContain('"$SLOW_PLAN_RESULT" != success');
});
