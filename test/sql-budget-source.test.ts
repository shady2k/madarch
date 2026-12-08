/**
 * The source read's SQL budget (madarch-uu83n): one repository, one path, read
 * through the function decision 0037 reads a file's text by
 * (`KnowledgeProduct.graphFileBlob`). The read hydrates the whole file kind and
 * its whole parent edge set today, so this number is the pre-fix one the fix of
 * ALX-3156 lowers in the change that lands it — and a per-item loop over a
 * catalogue would be caught here before that change.
 *
 * `bun run check` runs this file through `check:sql-budget`, and CI runs it both
 * there and in the blocking suite.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repositoryRoot } from '../scripts/check/architecture/sources.js';
import { compareSqlBudgets, readSqlBudgets, sqlBudgetProblemLines } from '../scripts/check/sql-budget/budget.js';
import { FILL_COUNTERS, measureSourceRead, phaseMeasurer, sourceReadFixture, type PhaseMeasurer, type SourceReadFixture } from './sql-budget-fixture.js';

let root = '';
let source: SourceReadFixture | undefined;
let measurer: PhaseMeasurer | undefined;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-sql-budget-source-'));
  source = await sourceReadFixture(root);
  measurer = phaseMeasurer(source.owner);
  // A cold process pays the store's first plan; the budget holds the steady state a page's read has.
  await source.read();
}, 120_000);

afterAll(async () => {
  await source?.close();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

test('one repository, one path, one file read: the source view stays within its budget', async () => {
  if (source === undefined || measurer === undefined) throw new Error('the fixture did not open');
  const phases = [await measureSourceRead(source, measurer)];
  console.log('sql budgets', JSON.stringify(Object.fromEntries(phases.map((phase) => [phase.counter, { statements: phase.statements, spans: Object.fromEntries(phase.bySpan) }]))));
  const budget = readSqlBudgets(repositoryRoot());
  if (!budget.ok) throw new Error(budget.refusal.message);
  const problems = compareSqlBudgets(new Map(phases.map((phase) => [phase.counter, phase.statements])), budget.budget, FILL_COUNTERS);
  expect(sqlBudgetProblemLines(problems)).toEqual([]);
}, 60_000);

test('three consecutive reads of one file state the same count', async () => {
  if (source === undefined || measurer === undefined) throw new Error('the fixture did not open');
  const runs: number[] = [];
  for (let run = 0; run < 3; run += 1) runs.push((await measureSourceRead(source, measurer)).statements);
  console.log('sql budget spread', JSON.stringify(runs));
  expect(runs[1]).toBe(runs[0]!);
  expect(runs[2]).toBe(runs[0]!);
}, 60_000);
