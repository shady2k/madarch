/**
 * The compact trace (ALX-2182): the calls a run makes thousands of times — a statement, a file read, a stat — are
 * folded into the boundary that holds them, and one line states the family's count, its time, its rows and bytes and
 * its failures. A failure keeps its own line, and the detailed record of one request is one setting away.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeTrace, openTrace, runInTrace, traceContext, withSpan, withSpanSync, withTraceContext } from '../src/obs/trace.js';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { enqueueFillRun, FILL_RUN_QUEUE, openFillRunQueue } from '../src/fill/run-jobs.js';
import { createTestDatabaseOwner } from './test-database.js';

const scratch = mkdtempSync(join(tmpdir(), 'madarch-trace-aggregation-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let runs = 0;
function runOf(work: (run: ReturnType<typeof openTrace>) => Promise<void>): Promise<ReturnType<typeof openTrace>> {
  runs += 1;
  const store = join(scratch, `store-${String(runs)}`);
  const run = openTrace({ store, runId: `aggregate-${String(runs)}` });
  return runInTrace(run, async () => {
    await work(run);
    closeTrace(run);
  }).then(() => run);
}

/** The attributes of one line, as numbers where the line states a number. */
function numbersOf(span: { attributes: Readonly<Record<string, unknown>> }): Record<string, number> {
  return Object.fromEntries(Object.entries(span.attributes).filter(([, value]) => typeof value === 'number')) as Record<string, number>;
}

describe('micro spans are folded into the boundary that holds them', () => {
  test('background work captured outside a trace belongs to no trace opened later', async () => {
    // A listener that opened outside any trace runs in the background; its reads land in no request trace opened while
    // it runs, nor does the sibling work that continues the same context (ALX-4277).
    let finish!: () => void;
    const done = new Promise<void>((resolve) => { finish = resolve; });
    withTraceContext(traceContext(), () => {
      setTimeout(() => {
        void withSpan('graph.records.batch', {}, async () => {
          await withSpan('graph.assertions.read', {}, async () => undefined);
          finish();
        });
      }, 10);
    });
    const run = openTrace({ store: join(scratch, 'store-detached'), runId: 'detached-background', console: false });
    try {
      await withSpan('poll', {}, async () => { await done; });
    } finally {
      closeTrace(run);
    }
    const spans = readTraceSpans(run.file);
    expect(spans.some(span => ['graph.records.batch', 'graph.assertions.read'].includes(span.name)
      || Number(span.attributes['agg.graph.records.batch.count'] ?? 0) > 0
      || Number(span.attributes['agg.graph.assertions.read.count'] ?? 0) > 0)).toBe(false);
  });

  test('background queue reads and their real PostgreSQL calls fold into the server summary', async () => {
    const owner = await createTestDatabaseOwner({ authenticated: false });
    const store = join(scratch, 'background');
    const queue = await openFillRunQueue(owner);
    const job = await enqueueFillRun(queue, { store, product: store, runId: 'fixture' });
    const run = openTrace({ store, runId: 'server-background' });
    try {
      if (!job.created) throw new Error('the fixture job was not enqueued');
      for (let index = 0; index < 40; index += 1) {
        expect(await queue.job(FILL_RUN_QUEUE, job.id)).toMatchObject({ state: 'created' });
      }
      await expect(owner.run(async (db) => await db.query('SELECT 1 / 0'))).rejects.toThrow('division by zero');
      closeTrace(run);
      const spans = readTraceSpans(run.file);
      const summary = spans.find((span) => span.name === 'trace.summary');
      expect(summary?.attributes).toMatchObject({
        'agg.queue.job.read.count': 40,
        'agg.db.statement.errors': 1,
      });
      expect(summary?.attributes['agg.db.run.count']).toBeGreaterThanOrEqual(41);
      expect(summary?.attributes['agg.db.statement.count']).toBeGreaterThanOrEqual(41);
      expect(summary?.attributes['db.statement.count']).toBe(summary?.attributes['agg.db.statement.count']);
      expect(spans.filter((span) => span.name === 'queue.job.read')).toHaveLength(0);
      expect(spans.filter((span) => span.name === 'db.statement')).toMatchObject([{ failed: true, attributes: { 'db.operation': 'SELECT' } }]);
      expect(readFileSync(run.file).length).toBeLessThan(12_000);
    } finally {
      closeTrace(run);
      await queue.stop();
      await owner.close();
    }
  });

  test('a request states its statements and reads once, with their count, time and rows', async () => {
    const run = await runOf(async () => {
      await withSpan('graphql.request', {}, async () => {
        for (let at = 0; at < 5; at += 1) {
          await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
            span.setAttribute('db.rows', at + 1);
          });
        }
        for (let at = 0; at < 3; at += 1) {
          withSpanSync('fs.read', { 'file.path': `/work/file-${String(at)}.ts` }, (span) => { span.setAttribute('file.bytes', 100); });
        }
      });
    });
    const spans = readTraceSpans(run.file);
    // No line per call: the family is stated on its boundary, and only there.
    expect(spans.filter((span) => span.name === 'db.query')).toHaveLength(0);
    expect(spans.filter((span) => span.name === 'fs.read')).toHaveLength(0);
    const request = spans.find((span) => span.name === 'graphql.request')!;
    const numbers = numbersOf(request);
    expect(numbers['agg.db.query.count']).toBe(5);
    expect(numbers['agg.db.query.attr.db.rows']).toBe(15);
    expect(numbers['agg.db.query.ms']).toBeGreaterThanOrEqual(0);
    expect(numbers['agg.db.query.max_ms']).toBeLessThanOrEqual(numbers['agg.db.query.ms']!);
    expect(numbers['agg.fs.read.count']).toBe(3);
    expect(numbers['agg.fs.read.attr.file.bytes']).toBe(300);
    // The family's dimensions are fixed: three different paths, no key per path, and no path anywhere in the line.
    const keys = Object.keys(request.attributes).filter((key) => key.startsWith('agg.fs.read.'));
    expect(keys.sort()).toEqual(['agg.fs.read.attr.file.bytes', 'agg.fs.read.count', 'agg.fs.read.max_ms', 'agg.fs.read.ms']);
    expect(JSON.stringify(request.attributes)).not.toContain('/work/file-0.ts');
    // Memory is stated per boundary, not per read: the aggregate adds no line and no memory reading of its own.
    expect(typeof request.attributes['process.rss.peak']).toBe('number');
  });

  test('a failed call keeps its own line and the boundary counts it, so no error hides in a count', async () => {
    const run = await runOf(async () => {
      await withSpan('fill.unit', {}, async () => {
        withSpanSync('fs.stat', { 'file.path': '/work/missing.ts' }, () => { throw new Error('ENOENT: /work/missing.ts: no such file'); });
      }).catch(() => undefined);
    });
    const spans = readTraceSpans(run.file);
    const failed = spans.filter((span) => span.name === 'fs.stat');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.failed).toBe(true);
    expect(failed[0]!.attributes['micro.failed']).toBe(true);
    expect(failed[0]!.attributes['file.path']).toBe('/work/missing.ts');
    const unit = spans.find((span) => span.name === 'fill.unit')!;
    expect(numbersOf(unit)['agg.fs.stat.errors']).toBe(1);
    expect(String(unit.attributes['agg.fs.stat.error'])).toContain('/work/missing.ts');
  });

  test('the detailed record is one setting away: every micro span keeps its own line', async () => {
    const previous = process.env['MADARCH_TRACE_DETAIL'];
    try {
      process.env['MADARCH_TRACE_DETAIL'] = '1';
      const run = await runOf(async () => {
        await withSpan('graphql.request', {}, async () => {
          await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => { span.setAttribute('db.rows', 1); });
          withSpanSync('fs.read', { 'file.path': '/work/a.ts' }, () => undefined);
        });
      });
      const spans = readTraceSpans(run.file);
      expect(spans.filter((span) => span.name === 'db.query')).toHaveLength(1);
      expect(spans.filter((span) => span.name === 'fs.read')).toHaveLength(1);
      const request = spans.find((span) => span.name === 'graphql.request')!;
      expect(Object.keys(request.attributes).some((key) => key.startsWith('agg.'))).toBe(false);
    } finally {
      if (previous === undefined) delete process.env['MADARCH_TRACE_DETAIL'];
      else process.env['MADARCH_TRACE_DETAIL'] = previous;
    }
  });

  test('the numbers a micro span is opened with are summed in its family', async () => {
    const run = await runOf(async () => {
      await withSpan('fill.unit', {}, async () => {
        // `fs.write` hands the bytes it is about to write at the open (src/plugin/sandbox-darwin.ts:132): the count is
        // part of where the disk time and the bytes went, not a value the family loses (ALX-2211).
        withSpanSync('fs.write', { 'file.path': '/work/stderr.log', 'file.bytes': 37 }, () => undefined);
        withSpanSync('fs.write', { 'file.path': '/work/other.log', 'file.bytes': 5 }, () => undefined);
      });
    });
    const spans = readTraceSpans(run.file);
    expect(spans.filter((span) => span.name === 'fs.write')).toHaveLength(0);
    const unit = spans.find((span) => span.name === 'fill.unit')!;
    const numbers = numbersOf(unit);
    expect(numbers['agg.fs.write.count']).toBe(2);
    expect(numbers['agg.fs.write.attr.file.bytes']).toBe(42);
    // The path stays the family's fixed dimension and never its key.
    expect(Object.keys(unit.attributes).filter((key) => key.startsWith('agg.fs.write.'))).toEqual([
      'agg.fs.write.count', 'agg.fs.write.ms', 'agg.fs.write.max_ms', 'agg.fs.write.attr.file.bytes',
    ]);
  });

  test('the frequent graph families fold in the usual mode and keep their words in the detailed one', async () => {
    // The batch and the assertion read were 49 000 lines of a 323 MB trace (ALX-2211, ALX-2182): in the usual mode they
    // are two families of the boundary, and the detailed mode keeps their own lines with the string dimensions a reader
    // asks for by name.
    const usual = await runOf(async () => {
      await withSpan('fill.step', {}, async () => {
        await withSpan('graph.records.batch', {}, async () => {
          await withSpan('graph.assertions.read', { 'madarch.requests': 3, 'graph.kinds': '["idea"]', 'graph.subject.counts': '[1]' }, async () => undefined);
        });
      });
    });
    const folded = readTraceSpans(usual.file);
    expect(folded.filter((span) => ['graph.records.batch', 'graph.assertions.read'].includes(span.name))).toHaveLength(0);
    const step = folded.find((span) => span.name === 'fill.step')!;
    expect(numbersOf(step)['agg.graph.records.batch.count']).toBe(1);
    expect(numbersOf(step)['agg.graph.assertions.read.count']).toBe(1);
    expect(numbersOf(step)['agg.graph.assertions.read.attr.madarch.requests']).toBe(3);

    const previous = process.env['MADARCH_TRACE_DETAIL'];
    try {
      process.env['MADARCH_TRACE_DETAIL'] = '1';
      const detailed = await runOf(async () => {
        await withSpan('fill.step', {}, async () => {
          await withSpan('graph.records.batch', {}, async () => {
            await withSpan('graph.assertions.read', { 'madarch.requests': 3, 'graph.kinds': '["idea"]', 'graph.subject.counts': '[1]' }, async () => undefined);
          });
        });
      });
      const lines = readTraceSpans(detailed.file);
      const batch = lines.filter((span) => span.name === 'graph.records.batch');
      expect(batch).toHaveLength(1);
      const read = lines.filter((span) => span.name === 'graph.assertions.read');
      expect(read).toHaveLength(1);
      expect(read[0]!.parentSpanId).toBe(batch[0]!.spanId);
      expect(read[0]!.attributes['graph.kinds']).toBe('["idea"]');
      expect(read[0]!.attributes['graph.subject.counts']).toBe('[1]');
    } finally {
      if (previous === undefined) delete process.env['MADARCH_TRACE_DETAIL'];
      else process.env['MADARCH_TRACE_DETAIL'] = previous;
    }
  });

  test('a micro span with no boundary open is stated on the run summary, never lost', async () => {
    const run = await runOf(async () => {
      withSpanSync('fs.read', { 'file.path': '/work/root.ts' }, (span) => { span.setAttribute('file.bytes', 7); });
    });
    const spans = readTraceSpans(run.file);
    expect(spans.filter((span) => span.name === 'fs.read')).toHaveLength(0);
    const summary = spans.find((span) => span.name === 'trace.summary')!;
    expect(numbersOf(summary)['agg.fs.read.count']).toBe(1);
    expect(numbersOf(summary)['agg.fs.read.attr.file.bytes']).toBe(7);
    // The summary is still one line per run and still states the statements it counted.
    expect(readFileSync(run.file, 'utf8').trim().split('\n').length).toBe(spans.length);
  });
});
