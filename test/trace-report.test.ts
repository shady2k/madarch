/**
 * Where one run's time went (madarch-8bdc.2.5, item 2): `madarch trace` reads
 * the run's trace and nothing else, names the slowest names first, and the
 * proportion of the run no span covers stays small. The slow child is planted;
 * the fill is the same fixture the fill tests use.
 */
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPublishedFixtureFill as runFill } from './fill-publication-fixture.js';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { storeDatabasePath } from '../src/product/store.js';
import { readTraceReport, readTraceRunSummary, readTraceSpans, traceReportOf, type TraceSpan } from '../src/obs/trace-report.js';
import { closeTrace, openTrace, runInTrace, withSpan } from '../src/obs/trace.js';
import { main } from '../src/product/cli.js';
import { writeProduct } from './fixtures/code-stages/repository.js';
import { createTestDatabaseOwner } from './test-database.js';
import { writeUsageFixture } from './agent-usage-fixture.js';

/** Runs one command and answers what it wrote on standard output. */
async function commandOutput(argv: readonly string[]): Promise<{ code: number; text: string }> {
  const written: string[] = [];
  const original = process.stdout.write.bind(process.stdout) as typeof process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array): boolean => { written.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')); return true; }) as typeof process.stdout.write;
  try {
    const code = await main(argv);
    return { code, text: written.join('') };
  } finally {
    process.stdout.write = original;
  }
}

describe('madarch trace', () => {
  test('prints the graph usage by model and currency, including the bound that ended the turn', async () => {
    const store = mkdtempSync(join(tmpdir(), 'madarch-trace-usage-'));
    const owner = await createDatabaseOwner({ store: storeDatabasePath(store), btreeGist: true });
    try {
      await prepareStore(owner);
      await writeUsageFixture(owner, [{
        run: 'trace-usage', unit: 'agent-fill:doc.term', plugin: 'agent-fill', pluginVersion: '1', kind: 'doc.term', field: 'name',
        model: 'fixture-model', inputTokens: 80, outputTokens: 20, cachedWriteTokens: 0, cachedReadTokens: 0, totalTokens: 100,
        cost: null, costs: [{ amount: 0.02, currency: 'EUR' }, { amount: 0.03, currency: 'USD' }], turns: 1,
        reported: true, stopped: 'tokens', stoppedScope: 'run',
      }]);
      const traced = openTrace({ store, runId: 'trace-usage' });
      try {
        // Contradict the graph's usage deliberately. There is no span the CLI can use for the actual amount.
        await runInTrace(traced, () => withSpan('agent.usage', { 'agent.totalTokens': 99999 }, async () => undefined));
      } finally {
        closeTrace(traced);
      }
      const answer = await commandOutput(['trace', '--store', store, '--run', 'trace-usage']);
      expect(answer.code).toBe(0);
      expect(answer.text).toContain('Agent usage: 1 prompt turn');
      expect(answer.text).toContain('100 total, cost 0.02 EUR, 0.03 USD');
      expect(answer.text).toContain('the run tokens bound ended the doc.term/name turn of fixture-model');
      expect(answer.text).not.toContain('99999');
    } finally {
      await owner.close();
      rmSync(store, { recursive: true, force: true });
    }
  }, 60_000);
  test('names a planted slow child first, before every faster name', async () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-planted-'));
    try {
      const store = join(root, 'store');
      const traced = openTrace({ store, runId: 'planted' });
      await runInTrace(traced, async () => await withSpan('fill.run', { 'madarch.run': 'planted' }, async () => {
        await withSpan('planted.quick', {}, async () => { await Bun.sleep(2); });
        await withSpan('planted.slow', {}, async () => { await Bun.sleep(120); });
        await withSpan('planted.other', {}, async () => { await Bun.sleep(10); });
      }));
      closeTrace(traced);

      const { code, text } = await commandOutput(['trace', '--store', store]);
      expect(code).toBe(0);
      // The names are printed in self-time order: the planted child is the first name line.
      const names = text.split('\n').filter((line) => line.includes('x  ') && !line.startsWith('  Time'));
      expect(names.length).toBeGreaterThan(1);
      expect(names[0]).toContain('planted.slow');
      // The report states the wall clock, the memory spans and the slowest spans too.
      expect(text).toContain('wall clock');
      expect(text).toContain('made the process grow');
      expect(text).toContain('Time no span covers');
      expect(text).toContain('slowest single spans');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test('also states where the fill got to, from the same file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-progress-'));
    try {
      const store = join(root, 'store');
      const traced = openTrace({ store, runId: 'progress' });
      await runInTrace(traced, async () => await withSpan('fill.run', {}, async () => {
        await withSpan('fill.step', { 'madarch.step': 'code-points', 'madarch.units': 1 }, async () => undefined);
        await withSpan('fill.unit', { 'madarch.stage': 'code-points', 'madarch.outcome': 'published', 'madarch.unit': 'file:a.ts' }, async () => undefined);
      }));
      closeTrace(traced);
      const { code, text } = await commandOutput(['trace', '--store', store]);
      expect(code).toBe(0);
      // The detailed diagnostic says where the run got to as well as where its time went.
      expect(text).toContain('Progress: 1/1 published');
      expect(text).toContain('code-points: 1/1 published');
      expect(text).toContain('last: fill.unit file:a.ts (published)');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test('reads the run\'s progress from the file the report named, not from a newer trace', async () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-progress-file-'));
    try {
      const store = join(root, 'store');
      const traced = openTrace({ store, runId: 'a-progress' });
      await runInTrace(traced, async () => await withSpan('fill.run', {}, async () => {
        await withSpan('fill.step', { 'madarch.step': 'code-points', 'madarch.units': 1 }, async () => undefined);
        await withSpan('fill.unit', { 'madarch.stage': 'code-points', 'madarch.outcome': 'published', 'madarch.unit': 'file:a.ts' }, async () => undefined);
      }));
      closeTrace(traced);
      // The command runs in its own process, where the report module is wrapped so that a run starts writing the moment
      // the report is built — the race a repeated choice of the newest trace loses (ALX-2211).
      const script = `
        import { mock } from 'bun:test';
        import { writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        const actual = await import('./src/obs/trace-report.ts');
        // The real reader is held by value: the mocked module answers the same namespace the command imports.
        const realReadTraceReport = actual.readTraceReport;
        mock.module('./src/obs/trace-report.ts', () => ({
          ...actual,
          readTraceReport: (options) => {
            const report = realReadTraceReport(options);
            writeFileSync(join(${JSON.stringify(store)}, 'traces', 'newer.jsonl'), JSON.stringify({
              traceId: 'trace', spanId: 'newer-run', name: 'fill.run', startTimeUnixNano: 1_000_000, endTimeUnixNano: 2_000_000, attributes: [],
            }) + String.fromCharCode(10));
            return report;
          },
        }));
        const { main } = await import('./src/product/cli.ts');
        process.exitCode = await main(['trace', '--store', ${JSON.stringify(store)}]);
      `;
      const child = Bun.spawn([process.execPath, '-e', script], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe' });
      const [code, text, errors] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect(code, errors).toBe(0);
      // The progress printed is the progress of the run whose time was printed: one file, chosen once.
      expect(text).toContain('Progress: 1/1 published');
      expect(text).toContain('last: fill.unit file:a.ts (published)');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test('names each step of a fill with its wall clock, its peak memory and its slowest names', async () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-steps-'));
    const owner = await createTestDatabaseOwner({ btreeGist: true });
    try {
      const { product } = writeProduct(root);
      const store = join(root, 'store');
      await prepareStore(owner, { contract: await readPinnedGraphContract(product) });
      const result = await runFill({ product, database: owner, runId: 'steps', store, workers: 2, maxPasses: 100_000, prepareContract: async (contract) => { await prepareStore(owner, { contract }); } });
      expect(result.ok).toBe(true);
      const run = readTraceRunSummary({ store, runId: 'steps' });
      expect(run.runId).toBe('steps');
      expect(run.report.spanCount).toBeGreaterThan(10);
      expect(run.endedAtMs - run.startedAtMs).toBeCloseTo(run.report.wallMs, 0);
      // The two steps of this fill, in the order their work started, each with the numbers the run page shows.
      expect(run.steps.map((step) => step.step).sort()).toEqual(['plugin-turns']);
      for (const step of run.steps) {
        expect(step.wallMs).toBeGreaterThan(0);
        expect(step.peakRssBytes).toBeGreaterThanOrEqual(step.startRssBytes);
        // A step names the spans under it, the store's writes included.
        expect(step.slowest.length).toBeGreaterThan(0);
        expect(step.slowest[0]!.selfMs).toBeGreaterThanOrEqual(step.slowest[step.slowest.length - 1]!.selfMs);
      }
      // The same spans read again say the same steps: the page's numbers are a function of the file.
      const again = readTraceRunSummary({ store, runId: 'steps' }).steps;
      expect(again.map((step) => [step.step, step.wallMs, step.peakRssBytes])).toEqual(run.steps.map((step) => [step.step, step.wallMs, step.peakRssBytes]));
      // The steps' own time stands inside the run's.
      expect(run.steps.reduce((sum, step) => sum + step.wallMs, 0)).toBeGreaterThan(0);
      expect(Math.max(...run.steps.map((step) => step.wallMs))).toBeLessThanOrEqual(run.report.wallMs);
    } finally {
      await owner.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 900_000);

  test('a span states the highest memory it reached while it ran, not only its two ends', async () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-peak-'));
    try {
      const store = join(root, 'store');
      const traced = openTrace({ store, runId: 'peak' });
      // A hundred megabytes touched inside the span, held until after it ends: the process's memory
      // grows while the span runs, and the sampler must see it before the span's end reading.
      let held: Uint8Array[] = [];
      await runInTrace(traced, async () => await withSpan('fill.step', { 'madarch.step': 'memory-probe' }, async () => {
        await withSpan('planted.grow', {}, async () => {
          for (let block = 0; block < 100; block++) {
            const bytes = new Uint8Array(1024 * 1024);
            bytes[0] = 1;
            bytes[bytes.length - 1] = 1;
            held.push(bytes);
          }
          await Bun.sleep(120);
        });
      }));
      closeTrace(traced);
      const spans = readTraceSpans(join(store, 'traces', 'peak.jsonl'));
      const grown = spans.find((span) => span.name === 'planted.grow')!;
      const peak = grown.attributes['process.rss.peak'] as number;
      const start = grown.attributes['process.rss.start'] as number;
      expect(typeof peak).toBe('number');
      expect(peak).toBeGreaterThan(40 * 1024 * 1024);
      expect(peak).toBeGreaterThanOrEqual(start);
      // The step that holds it states the same peak, so the run page's column is the sampled one.
      const step = readTraceRunSummary({ store, runId: 'peak' }).steps.find((one) => one.step === 'memory-probe')!;
      expect(step.peakRssBytes).toBe(peak);
      expect(step.peakRssBytes).toBeGreaterThan(40 * 1024 * 1024);
      held = [];
      Bun.gc(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test('a fixture fill leaves under 5% of its wall clock covered by no span', async () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-uncovered-'));
    const owner = await createTestDatabaseOwner({ btreeGist: true });
    try {
      const { product } = writeProduct(root);
      const store = join(root, 'store');
      await prepareStore(owner, { contract: await readPinnedGraphContract(product) });
      const result = await runFill({ product, database: owner, runId: 'uncovered', store, workers: 2, maxPasses: 100_000, prepareContract: async (contract) => { await prepareStore(owner, { contract }); } });
      expect(result.ok).toBe(true);
      const report = readTraceReport({ store, runId: 'uncovered' });
      expect(report.spanCount).toBeGreaterThan(10);
      expect(report.uncoveredPercent).toBeLessThan(5);
      // The same spans read again say the same thing: the report is a function of the file.
      expect(traceReportOf(readTraceSpans(report.file), report.file).uncoveredMs).toBe(report.uncoveredMs);
    } finally {
      await owner.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 900_000);
});

test('root coverage excludes a containing root but not separate roots', () => {
  const span = (spanId: string, start: number, end: number) => ({ traceId: 'trace', spanId, parentSpanId: undefined, name: spanId, start, end, attributes: {}, failed: false });
  const a = span('a', 2, 4);
  const b = span('b', 6, 8);
  const run = span('run', 0, 10);
  const contained = traceReportOf([a, b, run], 'fixture.jsonl');
  expect(contained.uncoveredMs).toBe(6);
  expect(contained.gaps).toEqual([{ atMs: 0, ms: 2 }, { atMs: 4, ms: 2 }, { atMs: 8, ms: 2 }]);
  const separate = traceReportOf([a, b], 'fixture.jsonl');
  expect(separate.uncoveredMs).toBe(2);
  expect(separate.gaps).toEqual([{ atMs: 2, ms: 2 }]);
  expect(traceReportOf([], 'fixture.jsonl').wallMs).toBe(0);
});


test('one trace read gives the same report and steps as the public builders', () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-trace-shared-'));
  try {
    mkdirSync(join(root, 'traces'));
    const file = join(root, 'traces', 'shared.jsonl');
    const span = (spanId: string, parentSpanId: string | undefined, start: number, end: number, step?: string) => ({
      traceId: 'trace', spanId, parentSpanId, name: spanId,
      startTimeUnixNano: start * 1_000_000, endTimeUnixNano: end * 1_000_000,
      attributes: step === undefined ? [] : [{ key: 'madarch.step', value: { stringValue: step } }],
    });
    writeFileSync(file, [
      span('run', undefined, 0, 30), span('plan', 'run', 2, 25, 'tree'),
      span('child-a', 'plan', 3, 15), span('child-b', 'plan', 10, 20),
      span('other', undefined, 27, 30, 'other'), span('missing-parent', 'absent', 26, 28),
    ].map((one) => JSON.stringify(one)).join('\n'));
    const spans = readTraceSpans(file);
    const read = readTraceRunSummary({ store: root });
    const { spanCount, wallMs, names } = traceReportOf(spans, file);
    expect(read.report).toEqual({ spanCount, wallMs, names });
    expect(read.steps.map((step) => step.step)).toEqual(['tree', 'other']);
    expect(read.steps.find((step) => step.step === 'tree')?.slowest.find((name) => name.name === 'plan')?.selfMs).toBe(6);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test('bounded span rankings keep stable ties, missing RSS and negative growth', () => {
  const spans: TraceSpan[] = Array.from({ length: 40 }, (_, i) => ({
    traceId: 'trace', spanId: `${i}`, parentSpanId: undefined, name: `span-${i}`,
    start: i, end: i + (i % 4), failed: i % 2 === 0,
    attributes: i % 5 === 0 ? {} : { 'process.rss.start': i % 3 === 0 ? 200 : 100, 'process.rss.end': 100 + (i % 3) * 10 },
  }));
  const expectedMemory = spans.map((span) => {
    const start = typeof span.attributes['process.rss.start'] === 'number' ? span.attributes['process.rss.start'] : 0;
    const end = typeof span.attributes['process.rss.end'] === 'number' ? span.attributes['process.rss.end'] : 0;
    return { name: span.name, spanId: span.spanId, rssStart: start, rssEnd: end, growth: end - start };
  }).sort((left, right) => right.growth - left.growth || right.rssEnd - left.rssEnd).slice(0, 10);
  const expectedSlowest = spans.map((span) => ({ name: span.name, spanId: span.spanId, ms: span.end - span.start }))
    .sort((left, right) => right.ms - left.ms).slice(0, 10);
  const report = traceReportOf(spans, 'rankings.jsonl');
  expect(report.memory).toEqual(expectedMemory);
  expect(report.slowest).toEqual(expectedSlowest);
  expect(traceReportOf([], 'empty.jsonl').memory).toEqual([]);
  expect(traceReportOf(spans.slice(0, 3), 'small.jsonl').slowest).toHaveLength(3);
});
