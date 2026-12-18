/**
 * The trace is evidence, not an archive (review of 3ad53fa0): a fill writes spans per unit, per batch and per pass,
 * with statement counts as attributes, and keeps only the newest N runs.
 */
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeTrace, openTrace, runInTrace, withSpan, withSpanSync } from '../src/obs/trace.js';
import { noteSideBytes, sweepRawTelemetry } from '../src/obs/retention.js';
import { rawRetentionOf } from '../src/knowledge/settings.js';
import { createTestDatabaseOwner } from './test-database.js';
import { readSlowRequests, TraceSpanReader } from '../src/obs/trace-report.js';

test.each([
  { limit: 16 * 1024 * 1024, retention: {}, padding: 70_000 },
  { limit: 12_000, retention: { bytes: 12_000 }, padding: 64 },
])('the active server trace keeps recent requests under its $limit byte limit', async ({ limit, retention, padding }) => {
  const store = mkdtempSync(join(tmpdir(), 'madarch-trace-rotation-'));
  const run = openTrace({ store, runId: 'server-rotation', retention, rolling: true });
  const reader = new TraceSpanReader();
  try {
    const requests = (batch: number): Promise<void> => runInTrace(run, async () => {
      // One writer batch. This exercises the live flush without waiting for its timer.
      for (let index = 0; index < 256; index += 1) {
        withSpanSync('http.request', {
          'http.request.method': 'GET', 'url.path': `/${String(batch)}/${String(index)}`, 'fixture.text': 'Ж'.repeat(padding),
        }, () => undefined);
      }
    });
    await requests(1);
    const first = statSync(run.file);
    expect(first.size).toBeLessThanOrEqual(limit);
    expect(await reader.readTraceRunSummary(run.file)).toMatchObject({ runId: run.runId });
    await requests(2);
    expect(statSync(run.file).size).toBeLessThanOrEqual(limit);
    expect(statSync(run.file).ino).not.toBe(first.ino);
    expect(await reader.readTraceRunSummary(run.file)).toMatchObject({ runId: run.runId });
    const paths = readSlowRequests({ store, runId: run.runId, overMs: 0 }).map((entry) => entry.path);
    expect(paths).toContain('/2/255');
    expect(paths.some((path) => path.startsWith('/1/'))).toBe(false);
    expect(readdirSync(join(store, 'traces')).sort()).toEqual(['server-rotation.jsonl', 'server-rotation.log.jsonl']);
  } finally {
    closeTrace(run);
    rmSync(store, { recursive: true, force: true });
  }
});

test('detailed tracing keeps standalone statement spans alongside transaction counts and errors', async () => {
  const store = mkdtempSync(join(tmpdir(), 'madarch-trace-spans-'));
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const detail = process.env['MADARCH_TRACE_DETAIL'];
  process.env['MADARCH_TRACE_DETAIL'] = '1';
  const trace = openTrace({ store, runId: 'policy' });
  if (detail === undefined) delete process.env['MADARCH_TRACE_DETAIL'];
  else process.env['MADARCH_TRACE_DETAIL'] = detail;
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

test('a run\'s side files weigh in the byte bound, so the bound weighs the whole record', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-side-bytes-'));
  const store = join(root, 'store');
  const folder = join(store, 'traces');
  mkdirSync(join(folder, 'old.agents'), { recursive: true });
  try {
    // The trace alone is under the budget; its exchanges push the record over it, so the record goes.
    writeFileSync(join(folder, 'old.jsonl'), 'x'.repeat(5_000));
    writeFileSync(join(folder, 'old.log.jsonl'), 'x'.repeat(100));
    writeFileSync(join(folder, 'old.agents', 'unit.json'), 'x'.repeat(2_000));
    const trace = openTrace({ store, runId: 'side-bytes', retention: { bytes: 6_000 } });
    closeTrace(trace);
    expect(readdirSync(folder)).not.toContain('old.jsonl');
    expect(readdirSync(folder)).not.toContain('old.agents');
    expect(readdirSync(folder)).toContain('side-bytes.jsonl');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the byte bound applies while the run writes, sweeps the older records and counts what it dropped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-live-budget-'));
  const store = join(root, 'store');
  const folder = join(store, 'traces');
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  mkdirSync(join(folder, 'older.agents'), { recursive: true });
  try {
    // Two older records stand under the budget at open; the run's own writing takes the store past it.
    writeFileSync(join(folder, 'older.jsonl'), 'x'.repeat(60_000));
    writeFileSync(join(folder, 'older.log.jsonl'), 'x'.repeat(100));
    writeFileSync(join(folder, 'older.agents', 'unit.json'), 'x'.repeat(20_000));
    writeFileSync(join(folder, 'newer.jsonl'), 'x'.repeat(15_000));
    utimesSync(join(folder, 'older.jsonl'), new Date(now - 2 * day), new Date(now - 2 * day));
    utimesSync(join(folder, 'older.log.jsonl'), new Date(now - 2 * day), new Date(now - 2 * day));
    utimesSync(join(folder, 'newer.jsonl'), new Date(now - 1 * day), new Date(now - 1 * day));
    const budget = 100_000;
    const trace = openTrace({ store, runId: 'live-budget', retention: { bytes: budget } });
    await runInTrace(trace, async () => {
      await withSpan('fill.unit', {}, async () => {
        // The reads are folded, so the run writes the order of its boundaries; enough of them to cross the sweep
        // interval, which takes the store past the bound while the run writes — not at the next start.
        for (let at = 0; at < 900; at += 1) {
          withSpanSync('fs.read', { 'file.path': `/work/file-${String(at)}.ts` }, (span) => { span.setAttribute('file.bytes', 64); });
        }
        for (let at = 0; at < 100; at += 1) await withSpan('fill.step', {}, async () => undefined);
      });
      closeTrace(trace);
      const lines = readFileSync(trace.file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as {
        name: string; attributes: { key: string; value: { intValue?: string; stringValue?: string; doubleValue?: number } }[];
      });
      const summary = lines.find((line) => line.name === 'trace.summary')!;
      const attribute = (key: string): number => {
        const held = summary.attributes.find((one) => one.key === key)?.value;
        return Number(held?.intValue ?? held?.doubleValue ?? held?.stringValue ?? 0);
      };
      // The sweep freed the room the older record took, and the run kept writing: nothing of it was dropped.
      expect(readdirSync(folder)).not.toContain('older.jsonl');
      expect(readdirSync(folder)).not.toContain('older.agents');
      expect(attribute('trace.retention.sweeps')).toBeGreaterThanOrEqual(1);
      expect(attribute('trace.bytes.written')).toBeGreaterThan(16_384);
      expect(attribute('trace.bytes.dropped')).toBe(0);
      // The aggregate is on the boundary, not one line per read: the trace stays of the order of the boundaries.
      const unit = lines.find((line) => line.name === 'fill.unit')!;
      const counted = unit.attributes.find((one) => one.key === 'agg.fs.read.count')?.value;
      expect(Number(counted?.intValue)).toBe(900);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a budget the run itself cannot fit drops its lines and reports the dropped bytes, keeping its summary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-drop-'));
  const store = join(root, 'store');
  const folder = join(store, 'traces');
  mkdirSync(folder, { recursive: true });
  try {
    writeFileSync(join(folder, 'older.jsonl'), 'x'.repeat(3_000));
    writeFileSync(join(folder, 'older.log.jsonl'), 'x'.repeat(100));
    const trace = openTrace({ store, runId: 'drop', retention: { bytes: 4_000 } });
    await runInTrace(trace, async () => {
      await withSpan('fill.unit', {}, async () => {
        // More than one batch: the run writes while it works, and the bound applies to that write.
        for (let at = 0; at < 400; at += 1) {
          await withSpan('fill.step', { 'madarch.step': `step-${String(at)}` }, async () => undefined);
        }
      });
      closeTrace(trace);
      const lines = readFileSync(trace.file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as {
        name: string; attributes: { key: string; value: { intValue?: string; doubleValue?: number; stringValue?: string } }[];
      });
      const summary = lines.find((line) => line.name === 'trace.summary');
      expect(summary).toBeDefined();
      const attribute = (key: string): number => {
        const held = summary!.attributes.find((one) => one.key === key)?.value;
        return Number(held?.intValue ?? held?.doubleValue ?? held?.stringValue ?? 0);
      };
      // The lines past the bound are refused and counted, and the summary that says so is the last line of the file.
      expect(attribute('trace.bytes.dropped')).toBeGreaterThan(0);
      expect(attribute('trace.bytes.dropped')).toBeGreaterThan(attribute('trace.bytes.written'));
      expect(lines[lines.length - 1]!.name).toBe('trace.summary');
      // Only the accounting line itself passes the bound at the close: no span of the run's stands beside it.
      expect(bytesBeforeSummary(lines)).toBeLessThanOrEqual(4_000);
      // The store stands under the machine's bound, the summary line that states the accounting aside.
      const summaryBytes = Buffer.byteLength(`${JSON.stringify(JSON.parse(readFileSync(trace.file, 'utf8').trim().split('\n').pop()!))}\n`);
      const traces = readdirSync(folder).filter((name) => name.endsWith('.jsonl'));
      const bytes = traces.reduce((sum, name) => sum + readFileSync(join(folder, name)).length, 0);
      expect(bytes).toBeLessThanOrEqual(4_000 + summaryBytes);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** The lines of one trace, as the record states them. */
function linesOf(file: string): { name: string; attributes: { key: string; value: { intValue?: string; doubleValue?: number; stringValue?: string } }[] }[] {
  return readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as {
    name: string; attributes: { key: string; value: { intValue?: string; doubleValue?: number; stringValue?: string } }[];
  });
}

/** The number one summary line states under a key. */
function summaryNumber(lines: ReturnType<typeof linesOf>, key: string): number {
  const summary = lines.find((line) => line.name === 'trace.summary');
  expect(summary).toBeDefined();
  const held = summary!.attributes.find((one) => one.key === key)?.value;
  return Number(held?.intValue ?? held?.doubleValue ?? held?.stringValue ?? 0);
}

/** The bytes a trace holds before its summary line: what the bound was asked to allow. */
function bytesBeforeSummary(lines: ReturnType<typeof linesOf>): number {
  return lines.slice(0, -1).reduce((sum, line) => sum + Buffer.byteLength(`${JSON.stringify(line)}\n`), 0);
}

/** One span line of a stated size: a padded attribute puts the line over the byte a bound names. */
function spanLine(name: string, bytes: number): string {
  return `${JSON.stringify({
    traceId: 'trace', spanId: name, name, startTimeUnixNano: 1_000_000, endTimeUnixNano: 2_000_000,
    attributes: [{ key: 'madarch.pad', value: { stringValue: 'x'.repeat(Math.max(0, bytes - 220)) } }],
  })}\n`;
}

test('a retry that appends to an earlier generation weighs the bytes it opened with', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-append-'));
  const store = join(root, 'store');
  const folder = join(store, 'traces');
  mkdirSync(folder, { recursive: true });
  try {
    // The generation before the retry took 9 600 bytes of the 12 000 the machine allows.
    const earlier = Array.from({ length: 4 }, (_, at) => spanLine(`earlier-${String(at)}`, 2_400)).join('');
    writeFileSync(join(folder, 'retry.jsonl'), earlier);
    const trace = openTrace({ store, runId: 'retry', retention: { bytes: 12_000 }, append: true });
    await runInTrace(trace, async () => {
      for (let at = 0; at < 20; at += 1) withSpanSync('fill.boundary', { 'madarch.step': `step-${String(at)}`, 'madarch.pad': 'x'.repeat(200) }, () => undefined);
      closeTrace(trace);
      const lines = linesOf(trace.file);
      // The generation it opened counts: the buffer is refused once the record as a whole passes the bound, and what
      // was dropped is stated rather than silently written past it.
      expect(summaryNumber(lines, 'trace.bytes.dropped')).toBeGreaterThan(0);
      expect(bytesBeforeSummary(lines)).toBeLessThanOrEqual(12_000);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a side record that grows after the open is weighed in the bound', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-side-growth-'));
  const store = join(root, 'store');
  const folder = join(store, 'traces');
  mkdirSync(folder, { recursive: true });
  try {
    const trace = openTrace({ store, runId: 'side-growth', retention: { bytes: 20_000 } });
    await runInTrace(trace, async () => {
      await withSpan('fill.unit', {}, async () => undefined);
      // The plugin's own words land beside the trace while the run writes (src/fill/plugin-turns.ts notes them there).
      const plugins = join(folder, 'side-growth.plugins');
      mkdirSync(plugins, { recursive: true });
      writeFileSync(join(plugins, 'unit.log'), 'x'.repeat(20_000));
      noteSideBytes(plugins, 20_000);
      for (let at = 0; at < 20; at += 1) withSpanSync('fill.after-side', { 'madarch.step': `step-${String(at)}` }, () => undefined);
      closeTrace(trace);
      const lines = linesOf(trace.file);
      // The record is its trace and what stands beside it: with the folder's 20 000 bytes counted, no line of the trace
      // after that growth fits, and the drop is stated.
      expect(summaryNumber(lines, 'trace.bytes.dropped')).toBeGreaterThan(0);
      expect(lines.filter((line) => line.name === 'fill.after-side')).toHaveLength(0);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the traces and the journal stand under one budget, so the oldest record of either frees the room a write needs', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-one-budget-'));
  const store = join(root, 'store');
  const folder = join(store, 'traces');
  const journal = join(store, 'journal');
  mkdirSync(folder, { recursive: true });
  mkdirSync(journal, { recursive: true });
  const hour = 60 * 60 * 1000;
  const now = Date.UTC(2026, 10, 15, 12);
  try {
    writeFileSync(join(folder, 'recent.jsonl'), 'x'.repeat(5_000));
    utimesSync(join(folder, 'recent.jsonl'), new Date(now - hour), new Date(now - hour));
    writeFileSync(join(journal, 'run-older.jsonl'), 'x'.repeat(5_000));
    utimesSync(join(journal, 'run-older.jsonl'), new Date(now - 2 * hour), new Date(now - 2 * hour));
    // Each folder is under the 10 000 the machine allows; the pair with the 4 000 a write needs is over it, and the
    // journal is the oldest record — so it is the one that goes, and the write has its room (ALX-2211).
    const swept = sweepRawTelemetry(store, { days: 30, bytes: 10_000, runs: 20 }, now, undefined, 4_000);
    expect(swept.removed.map((file) => file.slice(store.length + 1))).toEqual(['journal/run-older.jsonl']);
    expect(swept.keptBytes).toBe(5_000);
    expect(readdirSync(folder)).toEqual(['recent.jsonl']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a batch of spans keeps the lines that fit and counts the ones that do not', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-line-by-line-'));
  const store = join(root, 'store');
  mkdirSync(join(store, 'traces'), { recursive: true });
  try {
    // The bound fits one of the two spans and no sweep can free room for the other: nothing else stands in the store.
    const trace = openTrace({ store, runId: 'line-by-line', retention: { bytes: 2_000 } });
    await runInTrace(trace, async () => {
      withSpanSync('fill.first', { 'madarch.pad': 'x'.repeat(900) }, () => undefined);
      withSpanSync('fill.second', { 'madarch.pad': 'x'.repeat(900) }, () => undefined);
      closeTrace(trace);
      const lines = linesOf(trace.file);
      // One span stands under the bound and the other does not: the buffer is taken line by line, never as a whole.
      expect(lines.filter((line) => line.name === 'fill.first')).toHaveLength(1);
      expect(lines.filter((line) => line.name === 'fill.second')).toHaveLength(0);
      expect(summaryNumber(lines, 'trace.bytes.dropped')).toBeGreaterThan(0);
      expect(summaryNumber(lines, 'trace.bytes.written')).toBeLessThanOrEqual(2_000);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a sweep leaves every trace a writer holds open alone, not only the one that asked for it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-two-writers-'));
  const store = join(root, 'store');
  const folder = join(store, 'traces');
  mkdirSync(folder, { recursive: true });
  try {
    writeFileSync(join(folder, 'older.jsonl'), 'x'.repeat(3_000));
    // The first writer fills its record under its own, generous bound.
    const first = openTrace({ store, runId: 'first', retention: { bytes: 20_000 } });
    const written = await runInTrace(first, async () => {
      for (let at = 0; at < 6; at += 1) withSpanSync('fill.first-run', { 'madarch.pad': 'x'.repeat(700) }, () => undefined);
      // The batch the first writer holds is written before the second opens: a store weighs the lines on its disk.
      await Bun.sleep(30);
      // The second writer opens on a bound this store already exceeds: the sweep it runs frees the record that may go,
      // and the first writer's open trace stays, though it is the older of the two (ALX-2211).
      const second = openTrace({ store, runId: 'second', retention: { bytes: 3_000 } });
      expect(existsSync(first.file)).toBe(true);
      expect(existsSync(join(folder, 'older.jsonl'))).toBe(false);
      expect(existsSync(join(folder, 'second.jsonl'))).toBe(true);
      closeTrace(second);
      // The first writer goes on writing into the file it holds, and its record is still there to read.
      withSpanSync('fill.after-second', {}, () => undefined);
      return first.file;
    });
    closeTrace(first);
    const lines = linesOf(written);
    expect(lines.filter((line) => line.name === 'fill.first-run')).toHaveLength(6);
    expect(lines.filter((line) => line.name === 'fill.after-second')).toHaveLength(1);
    expect(existsSync(written)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a sweep writes no span of its own into the run that asked for it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-no-self-sweep-'));
  const store = join(root, 'store');
  const folder = join(store, 'traces');
  mkdirSync(folder, { recursive: true });
  try {
    writeFileSync(join(folder, 'older.jsonl'), 'x'.repeat(11_000));
    const trace = openTrace({ store, runId: 'quiet', retention: { bytes: 12_000 } });
    await runInTrace(trace, async () => {
      // One boundary over what the freed room allows: the write asks for a sweep, and the sweep is the last word.
      await withSpan('fill.unit', { 'madarch.pad': 'x'.repeat(1_500) }, async () => undefined);
      await Bun.sleep(200);
      closeTrace(trace);
    });
    const lines = linesOf(trace.file);
    // The sweep's own spans are no part of the run's record: written into the buffer that asked for the sweep they grew
    // it, and each flush asked for another one.
    expect(lines.filter((line) => ['telemetry.retention', 'trace.sideBytes'].includes(line.name))).toHaveLength(0);
    expect(summaryNumber(lines, 'trace.retention.sweeps')).toBe(1);
    // Only the accounting line may pass the bound while the run closes.
    expect(bytesBeforeSummary(lines)).toBeLessThanOrEqual(12_000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a second attempt of the same runId keeps the first attempt trace and writes its own trace when the default per-attempt limit was exhausted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-second-attempt-'));
  const store = join(root, 'store');
  try {
    const cap = 4_096;
    const first = openTrace({ store, runId: 'same-run', append: true, maxBytes: cap });
    await runInTrace(first, async () => {
      for (let at = 0; at < 30; at += 1) {
        withSpanSync('fill.attempt-1', { 'madarch.step': `a1-${String(at)}`, 'madarch.pad': 'a'.repeat(240) }, () => undefined);
      }
      closeTrace(first);
    });
    expect(first.bytesWritten).toBeGreaterThan(0);
    expect(first.bytesDropped).toBeGreaterThan(0);
    const afterFirst = readFileSync(first.file);
    expect(afterFirst.length).toBeGreaterThan(cap);

    const second = openTrace({ store, runId: 'same-run', append: true, maxBytes: cap });
    await runInTrace(second, async () => {
      for (let at = 0; at < 30; at += 1) {
        withSpanSync('fill.attempt-2', { 'madarch.step': `a2-${String(at)}`, 'madarch.pad': 'b'.repeat(240) }, () => undefined);
      }
      closeTrace(second);
    });
    const afterSecond = readFileSync(second.file);
    // Attempt 1 bytes are preserved verbatim at the start of the trace file.
    expect(afterSecond.subarray(0, afterFirst.length).equals(afterFirst)).toBe(true);
    // Attempt 2 gets its own per-attempt allowance instead of writing 0 bytes.
    expect(summaryNumber(linesOf(second.file).slice(-1), 'trace.bytes.written')).toBeGreaterThan(0);
    expect(summaryNumber(linesOf(second.file).slice(-1), 'trace.bytes.written')).toBeLessThanOrEqual(cap);
    expect(second.bytesDropped).toBeGreaterThan(0);
    const lines = linesOf(second.file);
    expect(lines.filter((line) => line.name === 'fill.attempt-1').length).toBeGreaterThan(0);
    expect(lines.filter((line) => line.name === 'fill.attempt-2').length).toBeGreaterThan(0);
    const summaries = lines.filter((line) => line.name === 'trace.summary');
    expect(summaries).toHaveLength(2);
    expect(summaryNumber([summaries[0]!], 'trace.bytes.written')).toBeGreaterThan(0);
    expect(summaryNumber([summaries[0]!], 'trace.bytes.written')).toBeLessThanOrEqual(cap);
    expect(summaryNumber([summaries[1]!], 'trace.bytes.written')).toBeGreaterThan(0);
    expect(summaryNumber([summaries[1]!], 'trace.bytes.written')).toBeLessThanOrEqual(cap);
    expect(() => openTrace({ store, runId: 'same-run', maxBytes: 0 })).toThrow(/maxBytes must be a positive integer/);
    const minCap = openTrace({ store, runId: 'min-cap', maxBytes: 1 });
    expect(minCap.runByteLimit).toBe(1);
    closeTrace(minCap);
    const defaultCap = openTrace({ store, runId: 'default-cap' });
    expect(defaultCap.runByteLimit).toBe(64 * 1024 * 1024);
    closeTrace(defaultCap);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
