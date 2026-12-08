/**
 * The source read's SQL budgets (madarch-uu83n): one repository, one path, read
 * through the function decision 0037 reads a file's text by
 * (`KnowledgeProduct.graphFileBlob`). Two measures hold the read. The statements
 * of its refusal of a link grow under a per-item loop over a catalogue. The rows
 * a successful read returns on a repository of one file and on one of two
 * hundred (ALX-3186, item 5) do not: a whole-kind hydration answers the same path
 * with the catalogue's rows while its statement count stays, so the rows are what
 * a returned hydration raises first.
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
import {
  FILL_COUNTERS, SOURCE_READ_ROW_COUNTERS, SOURCE_READ_SIZES, measureSourceRead, measureSourceReadRows, phaseMeasurer, sourceReadFixture, sourceReadSizeFixture,
  type PhaseMeasurer, type SourceReadFixture, type SourceReadSizeFixture,
} from './sql-budget-fixture.js';

let root = '';
let source: SourceReadFixture | undefined;
let measurer: PhaseMeasurer | undefined;
let sizes: readonly { readonly fixture: SourceReadSizeFixture; readonly measurer: PhaseMeasurer }[] = [];

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-sql-budget-source-'));
  source = await sourceReadFixture(root);
  measurer = phaseMeasurer(source.owner);
  // A cold process pays the store's first plan; the budgets hold the steady state a page's read has.
  await source.read();
  // One store per size, each a repository of its own: the same contract, so the second database clones the run's
  // template of the schema and the fixture pays it once.
  const opened: { fixture: SourceReadSizeFixture; measurer: PhaseMeasurer }[] = [];
  for (const size of SOURCE_READ_SIZES) {
    const fixture = await sourceReadSizeFixture(root, size);
    await fixture.read();
    opened.push({ fixture, measurer: phaseMeasurer(fixture.owner) });
  }
  sizes = opened;
}, 180_000);

afterAll(async () => {
  await source?.close();
  for (const held of sizes) await held.fixture.close();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

test('one repository, one path, one file read: the source view stays within its budget', async () => {
  if (source === undefined || measurer === undefined) throw new Error('the fixture did not open');
  const phases = [await measureSourceRead(source, measurer)];
  console.log('sql budgets', JSON.stringify(Object.fromEntries(phases.map((phase) => [phase.counter, { statements: phase.statements, spans: Object.fromEntries(phase.bySpan) }]))));
  const budget = readSqlBudgets(repositoryRoot());
  if (!budget.ok) throw new Error(budget.refusal.message);
  const problems = compareSqlBudgets(new Map(phases.map((phase) => [phase.counter, phase.statements])), budget.budget, [...FILL_COUNTERS, ...SOURCE_READ_ROW_COUNTERS]);
  expect(sqlBudgetProblemLines(problems)).toEqual([]);
}, 60_000);

test('the rows a successful read returns do not follow the repository size', async () => {
  const phases = [];
  for (const held of sizes) phases.push(await measureSourceReadRows(held.fixture, held.measurer));
  console.log('sql budget rows', JSON.stringify(Object.fromEntries(phases.map((phase) => [phase.counter, { rows: phase.statements, spans: Object.fromEntries(phase.bySpan) }]))));
  // The same path, the same blob and the same parent, in a repository of one file and in one of two hundred.
  expect(phases[1]?.statements).toBe(phases[0]?.statements);
  const budget = readSqlBudgets(repositoryRoot());
  if (!budget.ok) throw new Error(budget.refusal.message);
  const problems = compareSqlBudgets(new Map(phases.map((phase) => [phase.counter, phase.statements])), budget.budget, [...FILL_COUNTERS, 'source.read.one-file']);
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
