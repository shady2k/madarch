#!/usr/bin/env bun
/**
 * `scripts/slow-matrix.ts` prints the matrix of the `slow-files` job of
 * `.github/workflows/ci.yml` from `test/slow-files.json`: the entries that carry
 * `cases` are its required files, balanced by recorded duration. The workflow takes that JSON
 * through `fromJson`, so this script is the one place the required slow jobs are
 * decided — a case here that drifted would either drop a file's blocking coverage
 * or run a file the list does not name as required.
 *
 * The last case runs the script on a fixture tree whose list carries no `cases`:
 * GitHub refuses a matrix whose `include` is empty, so the script must refuse that
 * list itself instead of printing one.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, test } from 'bun:test';
import { parse } from 'yaml';
import { readSlowRunnerTimings, slowMatrix } from '../../scripts/slow-matrix.js';
import { readSlowList, testFiles, type SlowFile, type SlowList } from '../../scripts/run-tests.js';

const SCRIPT = resolve(import.meta.dir, '../../scripts/slow-matrix.ts');
const BATCH_RUNNER = resolve(import.meta.dir, '../../scripts/ci/run-slow-batch.sh');
const CI = resolve(import.meta.dir, '../../.github/workflows/ci.yml');
/** The CI workflow, read as data: its `slow-files` matrix is the data this script prints. */
const workflow = () => parse(readFileSync(CI, 'utf8'));
const row = (path: string, cases?: number, seconds = 31): SlowFile => ({
  path,
  seconds,
  reason: 'green-slow',
  result: 'green',
  owner: 'madarch-x9a7',
  defect: 'The case drives a real fill.',
  replacement: 'Assert the same answer on the trimmed fixture.',
  exit: 'Remove this entry after a green run at or below 30 seconds.',
  ...(cases === undefined ? {} : { cases }),
});
const list = (files: SlowFile[]): SlowList => ({ version: 1, measuredOn: 'today', files });

test('the matrix omits entries without case counts and never emits empty batches', () => {
  const third = 'test/c.test.ts';
  expect(slowMatrix(list([row('test/b.test.ts'), row('test/a.test.ts', 2), row(third, 1)]))).toEqual({
    include: [
      { batch: 1, estimatedSeconds: 31, files: JSON.stringify([{ file: 'test/a.test.ts', cases: 2 }]) },
      { batch: 2, estimatedSeconds: 31, files: JSON.stringify([{ file: third, cases: 1 }]) },
    ],
  });
});

test('the longest files go to different batches before short files fill in', () => {
  const slow = list(Array.from({ length: 10 }, (_, index) =>
    row(`test/${index}.test.ts`, 1, index < 5 ? 30 : (index - 4) * 30),
  ));
  expect(slowMatrix(slow).include.map(batch => batch.estimatedSeconds)).toEqual([210, 210, 180]);
});

test('measured runner timings replace slow-list seconds and fall back for unlisted files', () => {
  const slow = list([
    row('test/a.test.ts', 1, 700),
    row('test/b.test.ts', 1, 600),
    row('test/c.test.ts', 1, 500),
    row('test/d.test.ts', 1, 100),
  ]);
  const runnerTimings = {
    'test/a.test.ts': 550_000,
    'test/b.test.ts': 540_000,
    'test/c.test.ts': 530_000,
  };
  const matrix = slowMatrix(slow, { runnerTimings });
  expect(matrix.include.map(batch => batch.estimatedSeconds)).toEqual([550, 540, 630]);
  expect(JSON.parse(matrix.include[2]!.files)).toEqual([
    { file: 'test/c.test.ts', cases: 1 },
    { file: 'test/d.test.ts', cases: 1 },
  ]);
});

test('the repository list yields three batches that cover each required case count exactly once', () => {
  const root = resolve(import.meta.dir, '../..');
  const slow = readSlowList(root, testFiles(root));
  const matrix = slowMatrix(slow, { runnerTimings: readSlowRunnerTimings(root) });
  expect(matrix.include).toHaveLength(3);
  const planned = matrix.include.flatMap(batch => JSON.parse(batch.files) as { file: string; cases: number }[]);
  const required = slow.files.flatMap(({ path, cases, result }) => {
    if (cases === undefined) return [];
    expect(result).toBe('green');
    expect(Number.isInteger(cases) && cases > 0).toBe(true);
    return [{ file: path, cases }];
  });
  expect(planned.toSorted((left, right) => left.file.localeCompare(right.file)))
    .toEqual(required.toSorted((left, right) => left.file.localeCompare(right.file)));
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

test('the workflow passes the planned batch to the per-file case proof through the environment', () => {
  const jobs = workflow().jobs;
  expect(jobs['slow-files'].needs).toBe('slow-plan');
  expect(jobs['slow-files'].strategy.matrix).toBe('${{ fromJson(needs.slow-plan.outputs.matrix) }}');
  expect(jobs['slow-plan'].outputs.matrix).toBe('${{ steps.matrix.outputs.matrix }}');
  const step = jobs['slow-plan'].steps.find((entry: { id?: string }) => entry.id === 'matrix');
  expect(step.run).toContain('bun scripts/slow-matrix.ts');
  const runner = jobs['slow-files'].steps.find((entry: { run?: string }) => entry.run === 'bash scripts/ci/run-slow-batch.sh');
  const run = jobs['slow-files'].steps.map((entry: { run?: string }) => entry.run ?? '').join('\n');
  expect(runner.env.SLOW_BATCH).toBe('${{ matrix.files }}');
  // The matrix is data a probe may push: it reaches the shell as the step's
  // environment, never as the text the shell is handed.
  expect(run).not.toContain('${{ matrix.');
});

test('the batch reports test and case-proof failures and still runs later files', () => {
  const folder = mkdtempSync(join(tmpdir(), 'slow-batch-'));
  try {
    mkdirSync(join(folder, 'scripts'));
    // Stand in for the sandbox wrapper so the runner can be checked without sudo.
    writeFileSync(join(folder, 'scripts/plugin-sandbox-cgroup.sh'), `#!/bin/sh
path=$6
printf '%s:\\n 1 pass\\n 0 fail\\nRan 1 test across 1 file.\\n' "$path"
[ "$path" != "test/broken.test.ts" ]
`, { mode: 0o755 });
    const SLOW_BATCH = JSON.stringify([
      { file: 'test/broken.test.ts', cases: 1 },
      { file: 'test/short.test.ts', cases: 2 },
      { file: 'test/last.test.ts', cases: 1 },
    ]);
    const result = spawnSync('bash', [BATCH_RUNNER], {
      cwd: folder,
      env: { ...process.env, SLOW_BATCH },
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('test/broken.test.ts test command failed');
    expect(result.stderr).toContain('test/short.test.ts ran 1 passing cases');
    expect(result.stdout).toContain('\ntest/last.test.ts:\n');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the stable test status waits for the plan and for the slow files', () => {
  const jobs = workflow().jobs;
  expect(jobs.test.needs).toContain('slow-plan');
  expect(jobs.test.needs).toContain('slow-files');
  const last = jobs.test.steps.at(-1);
  expect(last.env.SLOW_PLAN_RESULT).toBe('${{ needs.slow-plan.result }}');
  expect(last.run).toContain('"$SLOW_PLAN_RESULT" != success');
});
