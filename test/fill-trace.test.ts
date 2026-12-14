import { prepareStore } from '../src/adapters/prepare-store.js';
/**
 * A fill that says what it is doing (madarch-8bdc.2.5, item 1): its trace is
 * written beside the store as it happens, one OTLP span per JSON line, and the
 * progress the MCP server's building answer shows is read from that trace.
 * The fixture is a product the test makes itself.
 */
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPublishedFixtureFill as runFill } from './fill-publication-fixture.js';
import { claimFillRun, enqueueFillRun, FILL_RUN_QUEUE, openFillRunQueue, settleFillRun } from '../src/fill/run-jobs.js';
import { readFillProgress } from '../src/obs/progress.js';
import { readTraceSpans, traceReportOf, TraceSpanReader } from '../src/obs/trace-report.js';
import { closeTrace, openTrace, traceFiles } from '../src/obs/trace.js';
import { settingsPath } from '../src/knowledge/settings.js';
import { seedRepositoryPlugins } from './enabled-plugins-fixture.js';
import { gitEnv } from './git-env.js';
import { commitProduct, SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';

/** One pinned source repository is enough to produce a real Git span and publish progress. */
function writeTraceProduct(root: string): string {
  const repository = join(root, 'source');
  mkdirSync(repository);
  writeFileSync(join(repository, 'main.ts'), 'export const value = 1;\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repository, env: gitEnv(SAMPLE_IDENTITY) });
  commitProduct(repository, 'Add the trace fixture source');

  const product = join(root, 'product');
  mkdirSync(join(product, 'repos'), { recursive: true });
  symlinkSync(repository, join(product, 'repos', 'source'), 'dir');
  writeFileSync(join(product, 'workspace.yaml'), [
    'schemaVersion: 1',
    'id: 5b0f1c3e-2d44-4a91-9f60-0c7a1e8b2d55',
    'name: trace-product',
    'repos:',
    '  - name: source',
    '    url: file:///source',
    '',
  ].join('\n'));
  seedRepositoryPlugins(product);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: product, env: gitEnv(SAMPLE_IDENTITY) });
  commitProduct(product, 'Declare the trace fixture product');
  return product;
}

describe('a fill writes its trace beside the store', () => {
  test('reopening queued evidence preserves both streams and their mirror', () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-retry-'));
    const store = join(root, 'store');
    const mirror = join(root, 'mirror');
    const previous = process.env['MADARCH_TRACE_OUTPUT'];
    try {
      process.env['MADARCH_TRACE_OUTPUT'] = mirror;
      mkdirSync(join(store, 'traces'), { recursive: true });
      mkdirSync(mirror);
      for (const folder of [join(store, 'traces'), mirror]) {
        writeFileSync(join(folder, 'retry.jsonl'), 'original trace\n');
        writeFileSync(join(folder, 'retry.log.jsonl'), 'original log\n');
      }
      // An older record of another run stands beside this one's: the sweep the retry runs at its open wants every byte
      // of the store gone, and the record it runs under — this run's trace and its log — is the one it must leave.
      writeFileSync(join(store, 'traces', 'older.jsonl'), 'older trace\n');
      writeFileSync(join(store, 'traces', 'older.log.jsonl'), 'older log\n');
      const run = openTrace({ store, runId: 'retry', append: true, retention: { bytes: 1 } });
      closeTrace(run);
      for (const folder of [join(store, 'traces'), mirror]) {
        expect(readFileSync(join(folder, 'retry.jsonl'), 'utf8').startsWith('original trace\n')).toBe(true);
        expect(readFileSync(join(folder, 'retry.log.jsonl'), 'utf8').startsWith('original log\n')).toBe(true);
      }
      expect(readdirSync(join(store, 'traces'))).not.toContain('older.jsonl');
      expect(readdirSync(join(store, 'traces'))).not.toContain('older.log.jsonl');
    } finally {
      if (previous === undefined) delete process.env['MADARCH_TRACE_OUTPUT'];
      else process.env['MADARCH_TRACE_OUTPUT'] = previous;
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('a queued retry keeps both evidence streams under the byte budget, and its trace reports progress', async () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-fill-trace-'));
    const owner = await createTestDatabaseOwner({ btreeGist: true });
    const settings = settingsPath(process.env);
    const previousSettings = existsSync(settings) ? readFileSync(settings) : undefined;
    const previousOutput = process.env['MADARCH_TRACE_OUTPUT'];
    let queue: Awaited<ReturnType<typeof openFillRunQueue>> | undefined;
    try {
      const product = writeTraceProduct(root);
      const store = join(root, 'store');
      const mirror = join(root, 'mirror');
      const runId = 'run-fill-trace';
      process.env['MADARCH_TRACE_OUTPUT'] = mirror;
      queue = await openFillRunQueue(owner);
      expect((await enqueueFillRun(queue, { product, store, runId })).created).toBe(true);
      const first = await claimFillRun(queue);
      if (first === null) throw new Error(`${store}:1: the fixture's initial fill claim was not taken`);
      expect(first.attempt).toBe(0);
      // Real repository turns exercise the trace, byte budget and progress fold. File, directory and history facts
      // have their own tests, as does the wall-clock delay of a retried unit in test/fill-run-recovery.test.ts.
      const fill = {
        product, database: owner, runId, store, workers: 2, maxPasses: 100_000,
        targets: { kinds: ['code.repository'], pluginsOnly: true },
        limits: { retryDelayMs: 0 },
      };
      const interrupted = new Error(`${product}:1: the fixture interrupted preparation before the run was planned`);
      await expect(runFill({
        ...fill, claim: { queueService: queue, queue: FILL_RUN_QUEUE, job: first },
        prepareContract: async () => { throw interrupted; },
      })).rejects.toThrow(interrupted.message);
      expect(await settleFillRun(owner, queue, first, { ok: false, message: interrupted.message })).toBe('retry');

      const streams = [join(store, 'traces'), mirror].flatMap((folder) => [
        join(folder, `${runId}.jsonl`), join(folder, `${runId}.log.jsonl`),
      ]).map((file) => ({ file, bytes: readFileSync(file) }));
      for (const stream of streams) expect(stream.bytes.length).toBeGreaterThan(1);
      // The bound the retry is held to is one its whole record fits under: the machine's byte bound now applies while
      // the run writes (ALX-2211), the generation a retry reopened counts toward it, and a line that does not fit is
      // dropped. A one-byte bound would leave the run's own steps out of the trace it reopens.
      const budget = 24 * 1024 * 1024;
      writeFileSync(settings, JSON.stringify({ traceRetentionBytes: budget }));
      // Make the real queue retry due without waiting through its delay.
      await owner.transaction('write', async (tx) => {
        await tx.query('UPDATE pgboss.job SET start_after = clock_timestamp() WHERE id = $1::uuid', [first.id]);
      });
      const second = await claimFillRun(queue);
      if (second === null) throw new Error(`${store}:1: the fixture's fill retry was not claimed`);
      expect(second.id).toBe(first.id);
      expect(second.attempt).toBe(1);
      const result = await runFill({
        ...fill, claim: { queueService: queue, queue: FILL_RUN_QUEUE, job: second },
        prepareContract: async (contract) => { await prepareStore(owner, { contract }); },
      });
      for (const stream of streams) {
        const bytes = readFileSync(stream.file);
        expect(bytes.length).toBeGreaterThan(stream.bytes.length);
        expect(bytes.subarray(0, stream.bytes.length).equals(stream.bytes)).toBe(true);
      }
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.state).toBe('succeeded');
      // The bound is the store's, and this retry stands under it: no line of the run's own was refused.
      const held = readdirSync(join(store, 'traces')).filter((name) => name.endsWith('.jsonl'))
        .reduce((sum, name) => sum + readFileSync(join(store, 'traces', name)).length, 0);
      expect(held).toBeLessThanOrEqual(budget);
      expect(await settleFillRun(owner, queue, second, { ok: true })).toBe('completed');

      const traces = traceFiles(store);
      expect(traces.map((one) => one.runId)).toEqual(['run-fill-trace']);
      const file = traces[0]!.file;
      expect(existsSync(file)).toBe(true);
      const lines = readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '');
      expect(lines.length).toBeGreaterThan(4);
      for (const line of lines) {
        const held = JSON.parse(line) as Record<string, unknown>;
        expect(typeof held['traceId']).toBe('string');
        expect(typeof held['spanId']).toBe('string');
        expect(typeof held['name']).toBe('string');
        expect(typeof held['startTimeUnixNano']).toBe('string');
        expect(typeof held['endTimeUnixNano']).toBe('string');
        expect(Array.isArray(held['attributes'])).toBe(true);
      }
      const spans = readTraceSpans(file);
      // Every span states the process's memory at its start and its end, and its own duration is the two times.
      for (const span of spans) {
        expect(typeof span.attributes['process.rss.start']).toBe('number');
        expect(typeof span.attributes['process.rss.end']).toBe('number');
        expect(span.end).toBeGreaterThanOrEqual(span.start);
      }
      // The run, its steps, its units and their phases are all named.
      const names = new Set(spans.map((span) => span.name));
      expect(names.has('fill.run')).toBe(true);
      expect(names.has('fill.step')).toBe(true);
      expect(names.has('fill.unit')).toBe(true);
      // The summary states the bound's own accounting: nothing of the record was dropped under it.
      const summary = spans.find((span) => span.name === 'trace.summary');
      expect(summary).toBeDefined();
      expect(summary!.attributes['trace.bytes.dropped']).toBe(0);
      for (const unit of spans.filter(span => span.name === 'fill.unit')) {
        expect(typeof unit.attributes['madarch.retriesLeft']).toBe('number');
      }
      expect(names.has('attempt.execute')).toBe(true);
      expect(names.has('db.transaction')).toBe(true);
      expect(names.has('process.git')).toBe(true);

      const progress = readFillProgress(file);
      expect(progress.published).toBeGreaterThan(0);
      expect(progress.failed).toBe(0);
      expect(Object.keys(progress.stages).length).toBeGreaterThan(0);
      expect(progress.pass).not.toBeNull();
      expect(progress.last).not.toBeNull();

      // The log beside the trace says the same run, and each line that has a span carries its trace and span id.
      const logFile = join(store, 'traces', 'run-fill-trace.log.jsonl');
      expect(existsSync(logFile)).toBe(true);
      const records = readFileSync(logFile, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(records.some((record) => record['message'] === 'fill started')).toBe(true);
      expect(records.some((record) => record['message'] === 'fill ended')).toBe(true);
      for (const record of records) expect(typeof record['level']).toBe('string');

      // The report of the same file: the run is its wall clock, and a name's share is a part of it.
      const report = traceReportOf(spans, file);
      expect(report.wallMs).toBeGreaterThan(0);
      expect(report.names.length).toBeGreaterThan(0);
      expect(report.names[0]!.percent).toBeLessThanOrEqual(100.0001);
    } finally {
      try {
        await queue?.stop();
      } finally {
        if (previousSettings === undefined) rmSync(settings, { force: true });
        else writeFileSync(settings, previousSettings);
        if (previousOutput === undefined) delete process.env['MADARCH_TRACE_OUTPUT'];
        else process.env['MADARCH_TRACE_OUTPUT'] = previousOutput;
        await owner.close();
        rmSync(root, { recursive: true, force: true });
      }
    }
  }, 900_000);
});

describe('the progress a status poll reads', () => {
  const span = (id: string, unit: string): string => JSON.stringify({
    traceId: 'trace', spanId: id, name: 'fill.unit',
    startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000000000000900',
    attributes: [
      { key: 'madarch.stage', value: { stringValue: 'repository-tree' } },
      { key: 'madarch.outcome', value: { stringValue: 'published' } },
      { key: 'madarch.unit', value: { stringValue: unit } },
    ],
  });

  test('a trace that did not grow answers the fold it answered before, and one that grew is folded again', async () => {
    // The poll asks every few seconds; only new lines advance its progress fold.
    const root = mkdtempSync(join(tmpdir(), 'madarch-fill-progress-'));
    try {
      mkdirSync(join(root, 'traces'));
      const file = join(root, 'traces', 'fill-run-progress.jsonl');
      writeFileSync(file, `${span('s1', 'a')}\n`);
      const reader = new TraceSpanReader();
      const first = await readFillProgress(file, reader);
      expect(first.spans).toBe(1);
      expect(first.published).toBe(1);
      // The same object, not one built again: the poll on a trace that did not move reads nothing.
      expect(await readFillProgress(file, reader)).toBe(first);
      writeFileSync(file, `${span('s2', 'b')}\n`, { flag: 'a' });
      const grown = await readFillProgress(file, reader);
      expect(grown).not.toBe(first);
      expect(grown.spans).toBe(2);
      expect(grown.published).toBe(2);
      expect(await readFillProgress(file, reader)).toBe(grown);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
