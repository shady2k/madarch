/**
 * The run page's trace read stays bounded (ALX-2138): the summary folds 1 MiB chunks without retaining decoded spans.
 * These fixtures pin parity with the full span builders, exact errors, and UTF-8 across chunk boundaries.
 * Progress keeps stage aggregates instead of spans.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readTraceSpans, summarizeTraceFile, traceSummaryOf, TraceSpanReader, type TraceSpan, type StepReport } from '../src/obs/trace-report.js';
import { readFillProgress } from '../src/obs/progress.js';

function indexSpans(spans: readonly TraceSpan[]) {
  const byId = new Map(spans.map((span) => [span.spanId, span]));
  const children = new Map<string, TraceSpan[]>();
  for (const span of spans) if (span.parentSpanId !== undefined && byId.has(span.parentSpanId)) {
    const list = children.get(span.parentSpanId) ?? []; list.push(span); children.set(span.parentSpanId, list);
  }
  const childMs = new Map<string, number>();
  for (const [id, items] of children) {
    let end = -Infinity, total = 0;
    for (const item of [...items].filter((x) => x.end > x.start).sort((a, b) => a.start - b.start)) {
      total += Math.max(0, item.end - Math.max(end, item.start)); end = Math.max(end, item.end);
    }
    childMs.set(id, total);
  }
  return { byId, childMs };
}
type SpanIndex = ReturnType<typeof indexSpans>;
const STEP_NAMES = 5;

function stepReportsOf(spans: readonly TraceSpan[], index: SpanIndex = indexSpans(spans)): StepReport[] {
  const { byId, childMs } = index;
  const namedStep = (span: TraceSpan): string | undefined => {
    const named = span.attributes['madarch.step'] ?? span.attributes['madarch.stage'];
    return typeof named === 'string' && named !== '' ? named : undefined;
  };
  // A span belongs to the nearest step on its own branch: one walk up the parents per span, cached per span.
  const stepOfSpan = new Map<string, string | undefined>();
  const stepFor = (span: TraceSpan): string | undefined => {
    const held = stepOfSpan.get(span.spanId);
    if (held !== undefined || stepOfSpan.has(span.spanId)) return held;
    const own = namedStep(span);
    if (own !== undefined) { stepOfSpan.set(span.spanId, own); return own; }
    const parent = span.parentSpanId === undefined ? undefined : byId.get(span.parentSpanId);
    const answer = parent === undefined ? undefined : stepFor(parent);
    stepOfSpan.set(span.spanId, answer);
    return answer;
  };
  // One entry per step, in the order the trace first names it.
  const steps = new Map<string, { spans: TraceSpan[]; plan: TraceSpan | undefined }>();
  for (const span of spans) {
    const step = stepFor(span);
    if (step === undefined) continue;
    const held = steps.get(step) ?? { spans: [], plan: undefined };
    held.spans.push(span);
    if (span.name === 'fill.step' && held.plan === undefined) held.plan = span;
    steps.set(step, held);
  }
  const reports: StepReport[] = [];
  for (const [step, held] of steps) {
    const selfBy = new Map<string, { count: number; selfMs: number }>();
    for (const one of held.spans) {
      const selfMs = Math.max(0, one.end - one.start - (childMs.get(one.spanId) ?? 0));
      const known = selfBy.get(one.name) ?? { count: 0, selfMs: 0 };
      selfBy.set(one.name, { count: known.count + 1, selfMs: known.selfMs + selfMs });
    }
    const slowest = [...selfBy.entries()]
      .map(([name, known]) => ({ name, count: known.count, selfMs: known.selfMs }))
      .sort((left, right) => right.selfMs - left.selfMs || (left.name < right.name ? -1 : 1))
      .slice(0, STEP_NAMES);
    let start = Number.POSITIVE_INFINITY;
    let end = 0;
    const peaks: number[] = [];
    const ends: number[] = [];
    for (const one of held.spans) {
      start = Math.min(start, one.start);
      end = Math.max(end, one.end);
      peaks.push(typeof one.attributes['process.rss.peak'] === 'number' ? one.attributes['process.rss.peak'] as number : 0);
      ends.push(typeof one.attributes['process.rss.end'] === 'number' ? one.attributes['process.rss.end'] : 0);
    }
    const rss = peaks.some((one) => one > 0) ? peaks : ends;
    const first = held.spans.find((one) => one.start === start);
    const startRss = typeof first?.attributes['process.rss.start'] === 'number' ? first.attributes['process.rss.start'] as number : 0;
    reports.push({
      step,
      spanId: held.plan?.spanId ?? '',
      wallMs: Math.max(0, end - start),
      peakRssBytes: rss.reduce((highest, one) => Math.max(highest, one), startRss),
      startRssBytes: startRss,
      slowest,
    });
  }
  const startOf = new Map(reports.map((report) => [report.step, (steps.get(report.step)?.spans ?? []).reduce((first, one) => Math.min(first, one.start), Number.POSITIVE_INFINITY)]));
  return reports.sort((left, right) => (startOf.get(left.step) ?? 0) - (startOf.get(right.step) ?? 0) || (left.step < right.step ? -1 : left.step > right.step ? 1 : 0));
}

const NANO = 1_000_000;

function spanLine(traceId: string, spanId: string, parentSpanId: string | undefined, name: string, start: number, end: number, attrs: string = ''): string {
  return JSON.stringify({
    traceId, spanId, parentSpanId, name,
    startTimeUnixNano: String(start * NANO), endTimeUnixNano: String(end * NANO),
    attributes: attrs === '' ? [] : JSON.parse(attrs),
  });
}

function fixtureFile(root: string, lines: readonly string[]): string {
  mkdirSync(join(root, 'traces'), { recursive: true });
  const file = join(root, 'traces', 'fixture.jsonl');
  writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

/** A line longer than the 1 MiB chunk whose UTF-8 bytes (multi-byte ž) straddle the boundary by construction. */
function boundaryLine(index: number): string {
  return spanLine('run', `boundary-${index}`, undefined, `boundary.span-${index}-${'ž'.repeat(700_000)}`, index, index + 1,
    JSON.stringify([{ key: 'process.rss.start', value: { intValue: '1' } }, { key: 'process.rss.end', value: { intValue: '2' } }]));
}

describe('the summary fold matches the public span builders', () => {
  test('out-of-order parents, step attribution, agent usage and the orphan root read identically', () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-summary-'));
    try {
      const file = fixtureFile(root, [
        spanLine('run', 'run', undefined, 'fill.run', 0, 30),
        spanLine('run', 'early-leaf', 'plan', 'fill.unit', 2, 3, JSON.stringify([{ key: 'process.rss.start', value: { intValue: '91' } }])),
        spanLine('run', 'plan', 'run', 'fill.step', 2, 25, JSON.stringify([{ key: 'madarch.step', value: { stringValue: 'tree' } }, { key: 'process.rss.start', value: { intValue: '12' } }])),
        spanLine('run', 'child-a', 'plan', 'fill.unit', 3, 15),
        spanLine('run', 'child-b', 'plan', 'fill.unit', 10, 20),
        spanLine('run', 'other', undefined, 'fill.run', 27, 30, JSON.stringify([{ key: 'madarch.stage', value: { stringValue: 'other' } }])),
        spanLine('run', 'orphan-root', 'absent', 'missing-parent', 26, 28),
        spanLine('run', 'agent-line', 'run', 'agent.usage', 1, 2, JSON.stringify([
          { key: 'agent.kind', value: { stringValue: 'doc.term' } }, { key: 'agent.field', value: { stringValue: 'definition' } },
          { key: 'agent.model', value: { stringValue: 'sonnet' } }, { key: 'agent.plugin', value: { stringValue: 'glossary' } },
          { key: 'agent.tokens.input', value: { intValue: '800' } }, { key: 'agent.tokens.output', value: { intValue: '200' } },
          { key: 'agent.tokens.total', value: { intValue: '1000' } }, { key: 'agent.cost.USD', value: { doubleValue: 0.5 } },
          { key: 'agent.bound.stop', value: { stringValue: 'cost' } }, { key: 'agent.bound.scope', value: { stringValue: 'plugin' } },
        ])),
      ]);
      const spans = readTraceSpans(file);
      const { report, steps, startedAtMs, endedAtMs } = summarizeTraceFile(file);
      const summary = traceSummaryOf(spans);
      expect(report).toEqual({ spanCount: summary.spanCount, wallMs: summary.wallMs, names: summary.names, agentUsage: summary.agentUsage });
      expect(steps).toEqual(stepReportsOf(spans));
      expect(startedAtMs).toBe(0);
      expect(endedAtMs).toBe(30);
      expect(report.spanCount).toBe(8);
      expect(steps.find((step) => step.step === 'tree')?.startRssBytes).toBe(91);
      expect(report.names.find((name) => name.name === 'missing-parent')).toEqual({ name: 'missing-parent', count: 1, selfMs: 2, percent: (2 / 30) * 100 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('every appended prefix agrees with the full main report', async () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-prefix-'));
    try {
      const file = fixtureFile(root, []);
      const reader = new TraceSpanReader();
      const plan = 'fedcba9876543210';
      const branch = 'fedcba9876543211';
      const step = (text: string) => ({ key: 'madarch.step', value: { stringValue: text } });
      const rss = (which: string, value: number) => ({ key: `process.rss.${which}`, value: { intValue: String(value) } });
      const line = (id: string, parent: string | undefined, name: string, start: number, end: number, attributes: readonly object[] = []) =>
        spanLine('run', id, parent, name, start, end, JSON.stringify(attributes));
      const rows = [
        line('early-plan', branch, 'fill.step', 20, 24, [rss('start', 50), rss('end', 900)]),
        line('nested', 'at-same-start', 'leaf', 20, 22),
        line('at-same-start', branch, 'leaf', 20, 30, [rss('start', 60), rss('end', 800)]),
        line('orphan', 'absent', 'orphan', 10, 19),
        line('orphan-child', 'orphan', 'child', 11, 15),
        line('overrides', branch, 'override', 25, 38, [step('override'), rss('start', 123), rss('end', 444)]),
        line('bridge', plan, 'bridge', 60, 80),
        line(branch, 'bridge', 'branch', 21, 40),
        line(plan, undefined, 'fill.step', 20, 500, [step('tree'), rss('start', 5)]),
        line('overrides-child', 'overrides', 'leaf', 27, 37, [rss('peak', 200), rss('end', 12345)]),
        line('empty-step-hides-stage', plan, 'leaf', 42, 43, [step(''), { key: 'madarch.stage', value: { stringValue: 'not-a-step' } }]),
        line('outside', branch, 'leaf', 32, 51, [rss('peak', 150), rss('end', 11000)]),
        line('zero', plan, 'leaf', 5, 5),
        line('reverse', plan, 'leaf', 16, 15),
        // Sorted disjoint additions rotate the tree; the bridge below absorbs
        // internal nodes, including ones with two children.
        ...Array.from({ length: 36 }, (_, at) => line((0xfffffffffffff000n + BigInt(at)).toString(16), plan, 'db', 100 + at * 10, 103 + at * 10)),
        line('join-intervals', plan, 'db', 181, 391),
        line('beside-joined', plan, 'db', 395, 402),
      ];
      for (const row of rows) {
        writeFileSync(file, `${row}\n`, { flag: 'a' });
        const spans = readTraceSpans(file);
        const value = await reader.readTraceRunSummary(file);
        const expected = traceSummaryOf(spans);
        expect(value.report).toEqual(expected);
        expect(value.steps).toEqual(stepReportsOf(spans));
        expect(value.startedAtMs).toBe(Math.min(...spans.map((span) => span.start)));
        expect(value.endedAtMs).toBe(Math.max(...spans.map((span) => span.end)));
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('the live reader accepts a completed tail once, skips an empty line, and keeps offsets', () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-tail-'));
    try {
      const traceDir = join(root, 'traces');
      mkdirSync(traceDir, { recursive: true });
      const file = join(traceDir, 'live.jsonl');
      writeFileSync(file, `${spanLine('run', 'first', undefined, 'fill.run', 0, 1)}\n`);
      const reader = new TraceSpanReader();
      expect(reader.read(file)).toEqual(readTraceSpans(file));
      writeFileSync(file, spanLine('run', 'second', 'first', 'fill.unit', 1, 2), { flag: 'a' });
      expect(reader.read(file)).toEqual(readTraceSpans(file));
      writeFileSync(file, '\n', { flag: 'a' });
      expect(reader.read(file)).toEqual(readTraceSpans(file));
      // The tail without its newline folds the line once.
      writeFileSync(file, spanLine('run', 'third', 'first', 'fill.unit', 2, 3), { flag: 'a' });
      expect(reader.read(file)).toEqual(readTraceSpans(file));
      // Its writer completes the line: nothing is folded twice.
      writeFileSync(file, '\n', { flag: 'a' });
      expect(reader.read(file)).toEqual(readTraceSpans(file));
      writeFileSync(file, `\n${spanLine('run', 'fourth', 'first', 'fill.unit', 3, 4)}\n`, { flag: 'a' });
      expect(reader.read(file)).toEqual(readTraceSpans(file));
      const { report } = summarizeTraceFile(file);
      expect(report.spanCount).toBe(4);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a malformed line reports its file and line, and a truncation reset keeps the reader live', () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-error-'));
    try {
      mkdirSync(join(root, 'traces'), { recursive: true });
      const file = fixtureFile(root, [spanLine('run', 'first', undefined, 'fill.run', 0, 1), spanLine('run', 'second', 'first', 'fill.unit', 1, 2)]);
      expect(() => summarizeTraceFile(file + 'x')).toThrow(/ENOENT|the store holds no trace/);
      writeFileSync(file, 'not JSON\n', { flag: 'a' });
      expect(() => summarizeTraceFile(file)).toThrow(`${file}:3:`);
      writeFileSync(file, `${spanLine('run', 'first', undefined, 'fill.run', 0, 1)}\n`);
      const reader = new TraceSpanReader();
      expect(reader.read(file)).toEqual(readTraceSpans(file));
      writeFileSync(file, spanLine('run', 'short', undefined, 'fill.run', 0, 1), { flag: 'w' });
      expect(reader.read(file)).toEqual(readTraceSpans(file));
      const replaced = join(root, 'traces', 'replacement.jsonl');
      writeFileSync(replaced, `${spanLine('run', 'other', undefined, 'fill.run', 0, 1)}\n`);
      renameSync(replaced, file);
      expect(reader.read(file)).toEqual(readTraceSpans(file));
      writeFileSync(file, 'not JSON\n', { flag: 'a' });
      expect(() => reader.read(file)).toThrow(`${file}:2:`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('1 MiB chunk boundaries carry multi-byte UTF-8 across chunks and deliver lines once', async () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-boundary-'));
    try {
      const lines = [boundaryLine(0), boundaryLine(1), boundaryLine(2), boundaryLine(3)];
      const file = fixtureFile(root, lines);
      for (const line of lines) expect(Buffer.byteLength(line, 'utf8')).toBeGreaterThan(1024 * 1024 - 1);
      const spans = readTraceSpans(file);
      expect(spans).toHaveLength(4);
      const expected = lines.map((line) => (JSON.parse(line) as { name: string }).name);
      for (const [at, span] of spans.entries()) expect(span.name).toBe(expected[at]!);
      const { report } = await new TraceSpanReader().readTraceRunSummary(file);
      expect(report.spanCount).toBe(4);
      expect(report.names.map((one) => one.name)).toEqual(expected);
      expect(report.names[0]?.selfMs).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});


test('progress folds string integers, appends and resets without retaining spans', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-progress-'));
  try {
    const first = spanLine('run', 'step', undefined, 'fill.step', 0, 1, JSON.stringify([
      { key: 'madarch.step', value: { stringValue: 'tree' } },
      { key: 'madarch.units', value: { intValue: '42' } },
    ]));
    const pass = spanLine('run', 'pass', undefined, 'scheduler.pass', 1, 2, JSON.stringify([
      { key: 'madarch.pass', value: { intValue: '3' } },
      { key: 'madarch.units', value: { intValue: '42' } },
      { key: 'madarch.phase.read', value: { intValue: '7' } },
    ]));
    const file = fixtureFile(root, [first]);
    const reader = new TraceSpanReader();
    expect((await readFillProgress(file, reader)).planned).toBe(42);
    writeFileSync(file, pass.slice(0, 20), { flag: 'a' });
    expect(() => readFillProgress(file)).toThrow(`${file}:2: the trace line is not JSON`);
    expect((await readFillProgress(file, reader)).spans).toBe(1);
    writeFileSync(file, pass.slice(20) + '\n', { flag: 'a' });
    expect((await readFillProgress(file, reader)).pass).toEqual({ pass: 3, units: 42, ms: 1, phases: { read: 7 } });
    await reader.readTraceRunSummary(file);
    expect((reader as unknown as { held?: unknown }).held).toBeUndefined();
    writeFileSync(file, first + '\n');
    expect((await readFillProgress(file, reader)).spans).toBe(1);
    const replacement = join(root, 'replacement');
    writeFileSync(replacement, pass + '\n');
    renameSync(replacement, file);
    expect((await readFillProgress(file, reader)).planned).toBe(0);
    expect((await readFillProgress(file, reader)).pass?.pass).toBe(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
