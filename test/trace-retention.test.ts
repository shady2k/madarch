/**
 * The trace is evidence, not an archive (review of 3ad53fa0): a fill writes spans per unit, per batch and per pass,
 * with statement counts as attributes, and keeps only the newest N runs.
 */
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeTrace, openTrace, runInTrace } from '../src/obs/trace.js';
import { sweepRawTelemetry } from '../src/obs/retention.js';
import { rawRetentionOf } from '../src/knowledge/settings.js';
import { createTestDatabaseOwner } from './test-database.js';

test('transactions aggregate statements and rows while standalone statements keep their span', async () => {
  const store = mkdtempSync(join(tmpdir(), 'madarch-trace-spans-'));
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const trace = openTrace({ store, runId: 'policy' });
  try {
    await runInTrace(trace, async () => {
      await owner.transaction('write', async (tx) => {
        await tx.query('CREATE TEMP TABLE trace_counts (id integer)');
        await tx.query('INSERT INTO trace_counts VALUES (1), (2)');
        await tx.query('/* probe */ SELECT * FROM trace_counts');
        await tx.query('UPDATE trace_counts SET id = 3 WHERE id = 1 RETURNING id');
        await tx.query('DELETE FROM trace_counts');
      });
      await expect(owner.transaction('snapshot', async (tx) => {
        await tx.query('SELECT 1');
        await tx.query('SELECT 1 / 0');
      })).rejects.toThrow('division by zero');
      await owner.run(async (db) => await db.query('SELECT 3'));
    });
    closeTrace(trace);
    const lines = readFileSync(trace.file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as {
      name: string; spanId: string; parentSpanId?: string; status?: { code: string };
      attributes: { key: string; value: { intValue?: string; stringValue?: string } }[];
      events?: { name: string; attributes: { key: string; value: { stringValue?: string } }[] }[];
    });
    const attributesOf = (line: typeof lines[number]) => Object.fromEntries(line.attributes.map(({ key, value }) => [key, value.intValue ?? value.stringValue]));
    const statements = lines.filter((line) => line.name === 'db.statement');
    expect(statements).toHaveLength(1);
    expect(statements[0]!.parentSpanId).toBe(lines.find((line) => line.name === 'db.run')!.spanId);
    expect(attributesOf(statements[0]!)).toMatchObject({ 'db.operation': 'SELECT' });
    const transactions = lines.filter((line) => line.name === 'db.transaction');
    expect(transactions).toHaveLength(2);
    expect(attributesOf(transactions[0]!)).toMatchObject({
      'db.statements': '5', 'db.rows': '3', 'db.selects': '1', 'db.inserts': '1', 'db.updates': '1', 'db.deletes': '1', 'db.other': '1',
    });
    expect(attributesOf(transactions[1]!)).toMatchObject({ 'db.statements': '2', 'db.rows': '1', 'db.selects': '2' });
    expect(transactions[1]!.status?.code).toBe('STATUS_CODE_ERROR');
    expect(transactions[1]!.events).toMatchObject([{
      name: 'db.statement.error', attributes: [
        { key: 'db.operation', value: { stringValue: 'SELECT' } },
        { key: 'error.message', value: { stringValue: expect.stringContaining('division by zero') } },
      ],
    }]);
    expect(attributesOf(lines.find((line) => line.name === 'trace.summary')!)).toMatchObject({ 'db.statement.count': '8' });
  } finally {
    closeTrace(trace);
    await owner.close();
    rmSync(store, { recursive: true, force: true });
  }
}, 60_000);

test('only the newest N run traces stand', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-keep-'));
  const store = join(root, 'store');
  const folder = join(store, 'traces');
  mkdirSync(folder, { recursive: true });
  for (let at = 0; at < 25; at += 1) {
    writeFileSync(join(folder, `fill-${String(at).padStart(2, '0')}.jsonl`), '{}\n');
    writeFileSync(join(folder, `fill-${String(at).padStart(2, '0')}.log.jsonl`), '{}\n');
    // A run's agent exchanges stand beside its trace, and go when the trace goes (madarch-64o5.88).
    mkdirSync(join(folder, `fill-${String(at).padStart(2, '0')}.agents`), { recursive: true });
    writeFileSync(join(folder, `fill-${String(at).padStart(2, '0')}.agents`, 'unit.json'), '{}\n');
  }
  const trace = openTrace({ store, runId: 'newest', retention: { runs: 20 } });
  closeTrace(trace);
  const names = readdirSync(folder).filter((name) => name.endsWith('.jsonl') && !name.endsWith('.log.jsonl'));
  expect(names).toHaveLength(20);
  expect(names).toContain('newest.jsonl');
  expect(names).not.toContain('fill-00.jsonl');
  expect(readdirSync(folder)).not.toContain('fill-00.agents');
  // Every trace kept keeps its exchanges: a run's record goes whole.
  for (const name of names.filter((held) => held !== 'newest.jsonl')) expect(readdirSync(folder)).toContain(name.replace(/\.jsonl$/u, '.agents'));
  rmSync(root, { recursive: true, force: true });
});

test('the oldest raw records go first: by age, then by the byte budget, and the logs with their traces', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-retention-'));
  const store = join(root, 'store');
  const folder = join(store, 'traces');
  const journal = join(store, 'journal');
  mkdirSync(folder, { recursive: true });
  mkdirSync(journal, { recursive: true });
  const day = 24 * 60 * 60 * 1000;
  const now = Date.UTC(2026, 10, 15, 12);
  const write = (dir: string, name: string, bytes: number, at: number): void => {
    writeFileSync(join(dir, name), 'x'.repeat(bytes));
    utimesSync(join(dir, name), new Date(at), new Date(at));
  };
  // Three runs, oldest first: two days, four days and five days old, each with its log.
  write(folder, 'recent.jsonl', 100, now - 2 * day);
  write(folder, 'recent.log.jsonl', 50, now - 2 * day);
  write(folder, 'old.jsonl', 100, now - 4 * day);
  write(folder, 'old.log.jsonl', 50, now - 4 * day);
  write(folder, 'older.jsonl', 100, now - 5 * day);
  write(folder, 'older.log.jsonl', 50, now - 5 * day);
  write(journal, 'run-old.jsonl', 100, now - 4 * day);

  // By age: three days keep the newest run and nothing of the others, their logs included.
  const aged = sweepRawTelemetry(store, { days: 3, bytes: null, runs: 20 }, now);
  expect(aged.removed.map((file) => file.slice(store.length + 1)).sort()).toEqual(['journal/run-old.jsonl', 'traces/old.jsonl', 'traces/old.log.jsonl', 'traces/older.jsonl', 'traces/older.log.jsonl']);
  expect(readdirSync(folder).sort()).toEqual(['recent.jsonl', 'recent.log.jsonl']);

  // By size: the budget is reached and the oldest record goes first, a trace with its log.
  write(folder, 'old.jsonl', 100, now - 1 * day);
  write(folder, 'old.log.jsonl', 50, now - 1 * day);
  const sized = sweepRawTelemetry(store, { days: 30, bytes: 200, runs: 20 }, now);
  expect(sized.removed.map((file) => file.slice(store.length + 1))).toEqual(['traces/recent.jsonl', 'traces/recent.log.jsonl']);
  expect(readdirSync(folder).sort()).toEqual(['old.jsonl', 'old.log.jsonl']);
  expect(sized.keptBytes).toBe(150);

  // A budget nothing exceeds removes nothing, and the count bound stands beside the two others.
  expect(sweepRawTelemetry(store, { days: 30, bytes: 10_000, runs: 20 }, now).removed).toEqual([]);
  expect(sweepRawTelemetry(store, { days: 30, bytes: null, runs: 0 }, now).removed.length).toBe(2);
  rmSync(root, { recursive: true, force: true });
});

test('the machine settings name the bounds, and the detailed logs default to three days', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-retention-settings-'));
  try {
    const home = join(root, 'madarch');
    mkdirSync(home, { recursive: true });
    const env = { MADARCH_HOME: home } as unknown as Parameters<typeof rawRetentionOf>[0];
    expect(rawRetentionOf(env)).toEqual({ days: 3, bytes: null, runs: 20 });
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ traceRetentionDays: 7, traceRetentionBytes: 5_000_000, traceRuns: 5 }));
    expect(rawRetentionOf(env)).toEqual({ days: 7, bytes: 5_000_000, runs: 5 });
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ traceRetentionDays: -1, traceRetentionBytes: 0 }));
    expect(rawRetentionOf(env)).toEqual({ days: 3, bytes: null, runs: 20 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
