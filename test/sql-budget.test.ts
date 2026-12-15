/**
 * The SQL budgets of a fill's phases (madarch-uu83n): the counter's own test, the
 * proof that the gate fails in both directions — a measurement above its budget
 * and a budget no measurement reaches — the proof that a budget raised together
 * with its entry is still a raise against the branch's base, the refusal of a
 * budget file that states what the schema forbids, and the measurements of the
 * fixed fixtures: one fill run of twelve units and one of forty-eight, the
 * predecessor snapshots a turn captures, and one product's applicability marks.
 *
 * `bun run check` runs this file through `check:sql-budget`, and CI runs it both
 * there and in the blocking suite, so a path that sends more statements than it
 * was measured at fails before a reviewer reads it.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { repositoryRoot } from '../scripts/check/architecture/sources.js';
import { budgetChanges, sqlBudgetBaseProblemLines } from '../scripts/check/sql-budget/base.js';
import { compareSqlBudgets, readSqlBudgetFile, readSqlBudgets, sqlBudgetProblemLines, unitOf, type SqlBudgetFile, type SqlBudgetUnit } from '../scripts/check/sql-budget/budget.js';
import { withSpan } from '../src/obs/trace.js';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import {
  MENTION_DICTIONARY_SIZES, SOURCE_READ_COUNTERS, applicabilityFixture, budgetFixtures, measureApplicability, measureFillPhases,
  measureMentionDictionary, measureSnapshotCaptures, mentionDictionaryFixture, phaseMeasurer,
  type ApplicabilityFixture, type BudgetFixtures, type MentionDictionaryFixture, type PhaseMeasure, type PhaseMeasurer,
} from './sql-budget-fixture.js';

let owner: TestDatabaseOwner | undefined;
let measurer: PhaseMeasurer | undefined;
let fixtures: BudgetFixtures | undefined;
let applicability: ApplicabilityFixture | undefined;
let applicabilityMeasurer: PhaseMeasurer | undefined;
let mentions: MentionDictionaryFixture | undefined;
let mentionsMeasurer: PhaseMeasurer | undefined;

beforeAll(async () => {
  owner = await createTestDatabaseOwner({ btreeGist: true });
  fixtures = await budgetFixtures(owner);
  measurer = phaseMeasurer(owner);
  applicability = await applicabilityFixture();
  applicabilityMeasurer = phaseMeasurer(applicability.owner);
  mentions = await mentionDictionaryFixture();
  mentionsMeasurer = phaseMeasurer(mentions.owner);
  // A cold process pays a one-time setup its later reads do not: the budgets hold the steady state.
  await everyPhase();
}, 240_000);

afterAll(async () => {
  await owner?.close();
  await applicability?.close();
  await mentions?.close();
});

/** Every measured phase of this file, on the fixtures that were opened. */
async function everyPhase(): Promise<PhaseMeasure[]> {
  if (owner === undefined || measurer === undefined || fixtures === undefined) throw new Error(`${import.meta.path}:1: the fill fixture did not open`);
  if (applicability === undefined || applicabilityMeasurer === undefined) throw new Error(`${import.meta.path}:1: the applicability fixture did not open`);
  if (mentions === undefined || mentionsMeasurer === undefined) throw new Error(`${import.meta.path}:1: the mention dictionary fixture did not open`);
  const dictionary: PhaseMeasure[] = [];
  // One tally measures one phase at a time: the sizes are measured one after the other, never together.
  for (const size of MENTION_DICTIONARY_SIZES) dictionary.push(await measureMentionDictionary(mentions, mentionsMeasurer, size));
  return [
    ...await measureFillPhases(owner, measurer, fixtures),
    ...await measureSnapshotCaptures(owner, measurer, fixtures),
    (await measureApplicability(applicability, applicabilityMeasurer)).phase,
    ...dictionary,
  ];
}

/** The budget the measurements are held against, as the tree commits it. */
function committedBudget(): SqlBudgetFile {
  const read = readSqlBudgets(repositoryRoot());
  if (!read.ok) throw new Error(read.refusal.message);
  return read.budget;
}

function measured(phases: readonly PhaseMeasure[]): Map<string, number> {
  return new Map(phases.map(phase => [phase.counter, phase.statements]));
}

/** The phases as one line of JSON, so a run states what it measured and where the statements went. */
function trace(phases: readonly PhaseMeasure[]): string {
  return JSON.stringify(Object.fromEntries(phases.map(phase => [phase.counter, { number: phase.statements, unit: phase.unit, statements: phase.rows, spans: Object.fromEntries(phase.bySpan) }])));
}

test('the counter counts the statements one phase sends and names the span they were sent in', async () => {
  if (owner === undefined || measurer === undefined) throw new Error('the fixture did not open');
  const database = owner;
  const counted = await measurer.measure('counter.self-check', async () => {
    await database.transaction('snapshot', async (tx) => {
      await withSpan('budget.self-check.span', {}, async () => {
        await tx.query('SELECT 1');
        await tx.query('SELECT 2');
      });
    });
  });
  // Two statements through the executor: the transaction's own BEGIN and COMMIT never pass through it.
  expect(counted.statements).toBe(2);
  expect(counted.rows).toBe(2);
  expect(Object.fromEntries(counted.bySpan)).toEqual({ 'budget.self-check.span': 2 });
});

test('a measured count above its budget fails, and a budget no measurement reaches fails', () => {
  const budget: SqlBudgetFile = {
    version: 1,
    measuredOn: '2026-12-07',
    environment: 'fixture',
    entries: [
      { counter: 'fixture.exceeded', statements: 3, note: 'the fixture budget of this case' },
      { counter: 'fixture.stale', statements: 9, note: 'the fixture budget of this case' },
      { counter: 'fixture.gone', statements: 4, note: 'the fixture budget of this case' },
    ],
  };
  // A measurement of one counter above its entry, one below its entry and one the file does not hold.
  const problems = compareSqlBudgets(new Map([['fixture.exceeded', 4], ['fixture.stale', 8], ['fixture.unlisted', 1]]), budget);
  expect(problems.map(problem => [problem.kind, problem.counter])).toEqual([
    ['exceeded', 'fixture.exceeded'],
    ['unmeasured', 'fixture.gone'],
    ['stale', 'fixture.stale'],
    ['unlisted', 'fixture.unlisted'],
  ]);
  expect(sqlBudgetProblemLines(problems)).toEqual([
    'fixture.exceeded: 4 statements, above its budget of 3 (the fixture budget of this case)',
    'fixture.gone: the budget file holds 4 statements and this run measured no such counter',
    'fixture.stale: 8 statements, below its budget of 9: the entry is stale, so lower it in this change (the fixture budget of this case)',
    'fixture.unlisted: the measurement reaches 1 statements and the budget file holds no entry, so a number nobody agreed to would stand unguarded',
  ]);
  // A budget no measurement reaches is not a failure when the run says it skipped the counter on purpose.
  expect(compareSqlBudgets(new Map(), budget, ['fixture.exceeded', 'fixture.stale', 'fixture.gone'])).toEqual([]);
  // The measured numbers of the fixture against their own entries: the gate's passing side.
  const agreed: SqlBudgetFile = { ...budget, entries: [{ counter: 'fixture.agreed', statements: 6, note: 'the fixture budget of this case' }] };
  expect(compareSqlBudgets(new Map([['fixture.agreed', 6]]), agreed)).toEqual([]);
  // A counter that counts rows says so, in the file and in the finding.
  const rows: SqlBudgetFile = { ...budget, entries: [{ counter: 'fixture.rows', statements: 6, unit: 'rows', note: 'the fixture budget of this case' }] };
  expect(sqlBudgetProblemLines(compareSqlBudgets(new Map([['fixture.rows', 7]]), rows))).toEqual([
    'fixture.rows: 7 rows, above its budget of 6 (the fixture budget of this case)',
  ]);
});

test('a budget file is refused by the field that breaks its schema', () => {
  const file = '.architecture/sql-budgets.json';
  const entry = { counter: 'fill.planning.read@12', statements: 10, note: 'the planning read of twelve units' };
  const budget = { version: 1, measuredOn: '2026-12-07', environment: 'fixture' };
  const refusal = (change: Readonly<Record<string, unknown>>): string => {
    const read = readSqlBudgetFile(file, JSON.stringify({ ...budget, entries: [entry], ...change }));
    if (read.ok) throw new Error(`${file}:1: the budget file was read, and this case holds what it refuses`);
    expect(read.refusal.file).toBe(file);
    return read.refusal.message;
  };
  // A blank string is not a day, and neither is a day the calendar does not hold.
  expect(refusal({ measuredOn: ' ' })).toBe('measuredOn: Invalid ISO date');
  expect(refusal({ measuredOn: '2026-02-30' })).toBe('measuredOn: Invalid ISO date');
  expect(refusal({ version: 2 })).toBe('version: Invalid input: expected 1');
  expect(refusal({ environment: '' })).toBe('environment: Too small: expected string to have >=1 characters');
  // A budget is a whole, non-negative number, and the field it names is the one the reader edits.
  expect(refusal({ entries: [{ ...entry, statements: 1.5 }] })).toBe('entries[0].statements: Invalid input: expected int, received number');
  expect(refusal({ entries: [{ ...entry, statements: -1 }] })).toBe('entries[0].statements: Too small: expected number to be >=0');
  expect(refusal({ entries: [{ ...entry, note: '  ' }] })).toBe('entries[0].note: a note states why the number is that number');
  expect(refusal({ entries: [{ ...entry, unit: 'bytes' }] })).toBe('entries[0].unit: Invalid option: expected one of "statements"|"rows"');
  // An entry, and the file, are exactly what the schema names: a field nobody reads is refused, not ignored.
  expect(refusal({ surprise: 1 })).toBe('the budget file: Unrecognized key: "surprise"');
  expect(refusal({ entries: [{ ...entry, surprise: 1 }] })).toBe('entries[0]: Unrecognized key: "surprise"');
  // What the schema accepts is read, and an entry that counts rows says so.
  const read = readSqlBudgetFile(file, JSON.stringify({ ...budget, entries: [{ ...entry, unit: 'rows' }] }));
  expect(read.ok ? { unit: unitOf(read.budget.entries[0]!), statements: read.budget.entries[0]!.statements } : read.refusal)
    .toEqual({ unit: 'rows', statements: 10 });
});

test('a budget raised together with its entry is still a raise against the base', () => {
  const entry = (counter: string, statements: number, unit?: 'rows'): SqlBudgetFile['entries'][number] => ({ counter, statements, ...(unit === undefined ? {} : { unit }), note: 'the fixture budget of this case' });
  const base: SqlBudgetFile = { version: 1, measuredOn: '2026-12-07', environment: 'fixture', entries: [entry('fill.turn-read.units@12', 13), entry('fill.planning.read@12', 10)] };
  // The change sends one statement more and writes the raised number into the file: the base still says 13.
  const raised: SqlBudgetFile = { ...base, entries: [entry('fill.turn-read.units@12', 14), entry('fill.planning.read@12', 9), entry('fill.snapshot.capture@12', 21)] };
  expect(budgetChanges(base, raised)).toEqual({ raised: [{ counter: 'fill.turn-read.units@12', from: 13, to: 14, unit: 'statements' }], unitChanges: [] });
  const report = { root: '/repo', base: 'abc123', baseHasBudget: true, ...budgetChanges(base, raised) };
  expect(sqlBudgetBaseProblemLines(report)).toEqual([
    '/repo/.architecture/sql-budgets.json:1: fill.turn-read.units@12: 14 statements since abc123, above the 13 the base holds: the budgets only shrink, so the statements are lowered instead of the number raised',
  ]);
  // Lowering a counter, removing one and adding one are not raises: only a counter's number growing is.
  const lowered: SqlBudgetFile = { ...raised, entries: [entry('fill.turn-read.units@12', 12), entry('fill.planning.read@12', 8)] };
  expect(sqlBudgetBaseProblemLines({ root: '/repo', base: 'abc123', baseHasBudget: true, ...budgetChanges(raised, lowered) })).toEqual([]);
  expect(sqlBudgetBaseProblemLines({ root: '/repo', base: 'abc123', baseHasBudget: true, ...budgetChanges({ ...base, entries: [] }, base) })).toEqual([]);
  // A counter that now counts rows is not comparable with the base's number of statements.
  const remeasured: SqlBudgetFile = { ...base, entries: [entry('fill.turn-read.units@12', 13, 'rows'), entry('fill.planning.read@12', 10)] };
  expect(budgetChanges(base, remeasured).unitChanges).toEqual([{ counter: 'fill.turn-read.units@12', from: 'statements', to: 'rows' }]);
  expect(sqlBudgetBaseProblemLines({ root: '/repo', base: 'abc123', baseHasBudget: true, ...budgetChanges(base, remeasured) })).toEqual([
    '/repo/.architecture/sql-budgets.json:1: fill.turn-read.units@12: the entry counted statements at abc123 and counts rows here, so the two numbers are not comparable: keep the unit and add a counter of its own',
  ]);
});

test('a budget problem names its file with forward slashes on every platform', () => {
  const entry = (counter: string, statements: number): SqlBudgetFile['entries'][number] => ({ counter, statements, note: 'the fixture budget of this case' });
  const base: SqlBudgetFile = { version: 1, measuredOn: '2026-12-07', environment: 'fixture', entries: [entry('fill.turn-read.units@12', 13)] };
  const raised: SqlBudgetFile = { ...base, entries: [entry('fill.turn-read.units@12', 14)] };
  expect(sqlBudgetBaseProblemLines({ root: 'D:\\repo', base: 'abc123', baseHasBudget: true, ...budgetChanges(base, raised) })).toEqual([
    'D:/repo/.architecture/sql-budgets.json:1: fill.turn-read.units@12: 14 statements since abc123, above the 13 the base holds: the budgets only shrink, so the statements are lowered instead of the number raised',
  ]);
});

test('the applicability read answers the marks the fixture wrote', async () => {
  if (applicability === undefined || applicabilityMeasurer === undefined) throw new Error('the fixture did not open');
  const { phase, marks } = await measureApplicability(applicability, applicabilityMeasurer);
  // The snapshot the read is given is the fixture's own manifest, and the marks are stored: the read resolves both.
  expect(marks.map(({ kind, state }) => [kind, state])).toEqual([['budget-absent', 'inapplicable'], ['budget-marked', 'applicable']]);
  expect(marks.every(mark => mark.evidence.length > 0)).toBe(true);
  expect(phase.statements).toBeGreaterThan(0);
});

test('the twelve-unit, forty-eight-unit and capture fixtures stay within their budgets', async () => {
  const phases = await everyPhase();
  console.log('sql budgets', trace(phases));
  const budget = committedBudget();
  const problems = compareSqlBudgets(measured(phases), budget, SOURCE_READ_COUNTERS);
  expect(sqlBudgetProblemLines(problems)).toEqual([]);
  // A counter's number counts what the file says it counts: the rows counters are rows, the rest statements.
  const units = new Map(phases.map(phase => [phase.counter, phase.unit]));
  const byCounter = (left: readonly [string, unknown], right: readonly [string, unknown]): number => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0);
  expect([...units.entries()].sort(byCounter))
    .toEqual(budget.entries.filter(entry => units.has(entry.counter)).map(entry => [entry.counter, unitOf(entry)] as [string, SqlBudgetUnit]).sort(byCounter));
}, 120_000);

test('three consecutive measurements of the same fixture state the same counts', async () => {
  const runs: string[] = [];
  for (let run = 0; run < 3; run += 1) runs.push(JSON.stringify([...measured(await everyPhase())]));
  console.log('sql budget spread', JSON.stringify(runs));
  expect(runs[1]).toBe(runs[0]!);
  expect(runs[2]).toBe(runs[0]!);
}, 120_000);
