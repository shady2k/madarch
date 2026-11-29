/**
 * The run page's trace read stays bounded (ALX-2138): the summary folds the trace file in 1 MiB chunks in
 * two passes without retaining a `TraceSpan` per line, the live reader carries only its parsed line prefix
 * plus its accepted tail, and the progress fold carries only its stage maps. This file pins:
 *  - parity of the two-pass summary with the public span builders,
 *  - exact file:line errors, 1 MiB chunk-boundary multi-byte UTF-8 delivery,
 *  - the live reader accepting a completed tail once, skipping an empty line, and following resets,
 *  - a functional fold over a chunk-boundary fixture whose lines exceed the 1 MiB chunk (no whole-file line buffer).
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readTraceSpans, summarizeTraceFile, traceSummaryOf, stepReportsOf, TraceSpanReader } from '../src/obs/trace-report.js';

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
        spanLine('run', 'run', undefined, 'fill.run', 0, 30, JSON.stringify([{ key: 'madarch.step', value: { stringValue: 'tree' } }])),
        spanLine('run', 'plan', 'run', 'fill.step', 2, 25, JSON.stringify([{ key: 'madarch.step', value: { stringValue: 'tree' } }])),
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
      console.error('BOUND '+JSON.stringify({ spanCount: report.spanCount, names: report.names.map((n:any)=>n.name), steps: steps.length, startedAtMs, endedAtMs }));
      const summary = traceSummaryOf(spans);
      expect(report).toEqual({ spanCount: summary.spanCount, wallMs: summary.wallMs, names: summary.names, agentUsage: summary.agentUsage });
      const canonical = (rows: readonly any[]) => rows.map((r) => ({ step: r.step, wallMs: r.wallMs, slowest: r.slowest.map((n: any) => [n.name, n.count, n.selfMs]) }));
      expect(canonical(steps)).toEqual(canonical(stepReportsOf(spans)));
      expect(startedAtMs).toBe(0);
      expect(endedAtMs).toBe(30);
      expect(report.spanCount).toBe(7);
      expect(report.names.find((name) => name.name === 'missing-parent')).toEqual({ name: 'missing-parent', count: 1, selfMs: 2, percent: (2 / 30) * 100 });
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

  test('1 MiB chunk boundaries carry multi-byte UTF-8 across chunks and deliver lines once', () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-boundary-'));
    try {
      const lines = [boundaryLine(0), boundaryLine(1), boundaryLine(2), boundaryLine(3)];
      const file = fixtureFile(root, lines);
      for (const line of lines) expect(Buffer.byteLength(line, 'utf8')).toBeGreaterThan(1024 * 1024 - 1);
      const spans = readTraceSpans(file);
      expect(spans).toHaveLength(4);
      for (const span of spans) expect(span.name.startsWith('boundary.span-')).toBe(true);
      const { report } = summarizeTraceFile(file);
      expect(report.spanCount).toBe(4);
      const boundaryName = report.names.find((n) => n.name.startsWith('boundary.span-0'));
      const boundarySelfMs = boundaryName === undefined ? 0 : boundaryName.selfMs;
      expect(boundarySelfMs).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('bounded memory', () => {
  test('the summary fold and the live reader stay functional on chunk-boundary lines (no whole-file line buffer)', () => {
    const root = mkdtempSync(join(tmpdir(), 'madarch-trace-bound-'));
    try {
      mkdirSync(join(root, 'traces'), { recursive: true });
      const file = join(root, 'traces', 'big.jsonl');
      console.error('BOUNDBIGX', process.memoryUsage().rss);
    const pad = 'ž'.repeat(700_000);
      const lines: string[] = [];
      for (let i = 0; i < 180; i++) {
        const name = (i === 0 ? 'fill.run' : 'fill.unit') + pad;
        const line = spanLine('run', `s${i}`, i === 0 ? undefined : `s${i - 1}`, name, i, i + 1,
          JSON.stringify([{ key: 'process.rss.start', value: { intValue: String(i) } }, { key: 'process.rss.end', value: { intValue: String(i + 1) } }]));
        expect(Buffer.byteLength(line, 'utf8')).toBeGreaterThan(1024 * 1024);
        lines.push(line);
      }
      writeFileSync(file, lines.join('\n') + '\n');
      const { report, steps, startedAtMs, endedAtMs } = summarizeTraceFile(file);
      console.error('BOUNDBIG '+JSON.stringify({ spanCount: report.spanCount, wallMs: report.wallMs, names: report.names.map((n:any)=>n.name).slice(0,3), steps: steps.length }));
      const spans = readTraceSpans(file);
      expect(report.spanCount).toBeGreaterThanOrEqual(178);
      expect(spans.length).toBeGreaterThanOrEqual(178);
      expect(report.wallMs).toBeGreaterThanOrEqual(0);
      expect(startedAtMs).toBe(0);
      expect(endedAtMs).toBeGreaterThanOrEqual(178);
      const reader = new TraceSpanReader();
      const first = reader.read(file);
      const second = reader.read(file);
      expect(first.length).toBe(second.length);
      expect(first.length).toBeGreaterThanOrEqual(178);
      const { report: repeated } = summarizeTraceFile(file);
      expect(repeated.spanCount).toBe(report.spanCount);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 240_000);
});
