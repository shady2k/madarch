import { expect, spyOn, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { closeTrace, openTrace, runInTrace, withSpanSync } from '../src/obs/trace.js';
import { readTraceRunSummary, readTraceSpans, summarizeTraceFile, traceReportOf, TraceSpanReader } from '../src/obs/trace-report.js';

const span = (id: string, name = 'fill.unit') => JSON.stringify({ traceId: 'run', spanId: id, parentSpanId: 'unfinished-parent', name, startTimeUnixNano: '1000000', endTimeUnixNano: '2000000', attributes: [] });

test('a live trace reader follows appends and resets on truncation or replacement', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'trace-reader-'));
  mkdirSync(join(folder, 'traces'));
  const file = join(folder, 'traces', 'run.jsonl');
  const reader = new TraceSpanReader();
  try {
    writeFileSync(file, span('first') + '\n');
    expect(reader.read(file)).toEqual(readTraceSpans(file));
    const spans = readTraceSpans(file);
    const { spanCount, wallMs, names, agentUsage } = traceReportOf(spans, file);
    expect(await readTraceRunSummary({ store: folder, runId: 'run' }, reader)).toEqual({
      file, runId: 'run', startedAtMs: 1, endedAtMs: 2,
      report: { spanCount, wallMs, names, agentUsage }, steps: [],
    });
    const next = span('second');
    appendFileSync(file, next.slice(0, 20));
    expect(reader.read(file).map((one) => one.spanId)).toEqual(['first']);
    appendFileSync(file, next.slice(20) + '\n');
    expect(reader.read(file)).toEqual(readTraceSpans(file));
    appendFileSync(file, span('third'));
    expect(reader.read(file)).toEqual(readTraceSpans(file));
    appendFileSync(file, '\n');
    expect(reader.read(file)).toEqual(readTraceSpans(file));
    writeFileSync(file, span('short') + '\n');
    expect(reader.read(file)).toEqual(readTraceSpans(file));
    writeFileSync(join(folder, 'replacement'), span('other') + '\n');
    renameSync(join(folder, 'replacement'), file);
    expect(reader.read(file)).toEqual(readTraceSpans(file));
    appendFileSync(file, 'not JSON\n');
    expect(() => reader.read(file)).toThrow(`${file}:2:`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('live summaries read only appended bytes or the unfinished tail, and sealed growth replays', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'trace-reader-delta-'));
  const file = join(folder, 'run.jsonl');
  const reads: { position: number; bytes: number }[] = [];
  const reader = new TraceSpanReader((fd, chunk, offset, length, position) => {
    const bytes = readSync(fd, chunk, offset, length, position);
    reads.push({ position, bytes });
    return bytes;
  });
  try {
    const first = span('first') + '\n';
    writeFileSync(file, first);
    const pending = reader.readTraceRunSummary(file);
    expect(reader.readTraceRunSummary(file)).toBe(pending);
    const initial = await pending;
    expect(reads.splice(0)).toEqual([{ position: 0, bytes: Buffer.byteLength(first) }]);
    const warmParse = spyOn(JSON, 'parse');
    const warm = reader.readTraceRunSummary(file);
    const warmCalls = warmParse.mock.calls.length;
    warmParse.mockRestore();
    expect(await warm).toBe(initial);
    expect(warmCalls).toBe(0);
    expect(reads.splice(0)).toEqual([]);

    const parent = span('unfinished-parent', 'fill.step') + '\n';
    const start = statSync(file).size;
    appendFileSync(file, parent.slice(0, 20));
    expect(await reader.readTraceRunSummary(file)).toBe(initial);
    expect(reads.splice(0)).toEqual([{ position: start, bytes: 20 }]);
    appendFileSync(file, parent.slice(20));
    const deltaParse = spyOn(JSON, 'parse');
    const delta = reader.readTraceRunSummary(file);
    const parsedText = deltaParse.mock.calls.map(([text]) => text);
    deltaParse.mockRestore();
    const complete = await delta;
    expect(parsedText).toEqual([parent.slice(0, -1)]);
    expect(complete).toEqual(summarizeTraceFile(file));
    expect(complete.report.spanCount).toBe(2);
    expect(reads.splice(0)).toEqual([{ position: start, bytes: Buffer.byteLength(parent) }]);

    const close = span('close', 'trace.summary') + '\n';
    const beforeClose = statSync(file).size;
    appendFileSync(file, close);
    const sealed = await reader.readTraceRunSummary(file);
    expect(sealed.report.spanCount).toBe(3);
    expect(reads.splice(0)).toEqual([{ position: beforeClose, bytes: Buffer.byteLength(close) }]);
    expect(await reader.readTraceRunSummary(file)).toBe(sealed);
    expect(reads.splice(0)).toEqual([]);
    appendFileSync(file, span('unexpected') + '\n');
    expect(await reader.readTraceRunSummary(file)).toEqual(summarizeTraceFile(file));
    expect(reads.splice(0)).toEqual([{ position: 0, bytes: statSync(file).size }]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a complete tail and its delayed CRLF are one line; failures discard the whole mutated fold', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'trace-reader-rollback-'));
  const file = join(folder, 'run.jsonl');
  const reader = new TraceSpanReader();
  try {
    writeFileSync(file, span('first'));
    const first = await reader.readTraceRunSummary(file);
    appendFileSync(file, ' \t\r');
    expect(await reader.readTraceRunSummary(file)).toBe(first);
    appendFileSync(file, '\n' + span('second') + '\r\n\r\n');
    const second = await reader.readTraceRunSummary(file);
    const valid = statSync(file).size;
    expect(second.report.spanCount).toBe(2);
    appendFileSync(file, span('third') + '\nnot JSON\n');
    await expect(reader.readTraceRunSummary(file)).rejects.toThrow(`${file}:5: the trace line is not JSON`);
    await expect(reader.readTraceRunSummary(file)).rejects.toThrow(`${file}:5: the trace line is not JSON`);
    expect(second.report.spanCount).toBe(2);
    truncateSync(file, valid);
    appendFileSync(file, span('third'));
    expect((await reader.readTraceRunSummary(file)).report.spanCount).toBe(3);
    appendFileSync(file, 'junk');
    await expect(reader.readTraceRunSummary(file)).rejects.toThrow(`${file}:4: non-whitespace follows the accepted trace line`);
    truncateSync(file, valid);
    appendFileSync(file, '{');
    expect((await reader.readTraceRunSummary(file)).report.spanCount).toBe(2);
    expect(() => readTraceSpans(file)).toThrow(`${file}:4: the trace line is not JSON`);
    expect(() => summarizeTraceFile(file)).toThrow(`${file}:4: the trace line is not JSON`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a real short read after fstat fails without publishing; the next call starts again', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'trace-reader-short-'));
  const file = join(folder, 'run.jsonl');
  const first = span('first') + '\n';
  const chunkSize = 1024 * 1024;
  const second = span('second') + '\n';
  let cutAt = -1;
  const reader = new TraceSpanReader((fd, chunk, offset, length, position) => {
    if (position === cutAt) {
      cutAt = -1;
      truncateSync(file, position);
    }
    return readSync(fd, chunk, offset, length, position);
  });
  try {
    writeFileSync(file, first);
    const initial = await reader.readTraceRunSummary(file);
    // The first chunk adds a real span, then reaches an unfinished blank line.
    appendFileSync(file, second + ' '.repeat(chunkSize - Buffer.byteLength(second)) + '\n');
    const shortAt = Buffer.byteLength(first) + chunkSize;
    cutAt = shortAt;
    await expect(reader.readTraceRunSummary(file)).rejects.toThrow(`${file}:3: short trace read at byte ${String(shortAt)}`);
    expect(initial.report.spanCount).toBe(1);
    appendFileSync(file, '\n' + span('replacement') + '\n');
    const recovered = await reader.readTraceRunSummary(file);
    expect(recovered).toEqual(summarizeTraceFile(file));
    expect(recovered.report.spanCount).toBe(3);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('an open replacement larger than its old trace starts a new generation', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'trace-reader-generation-'));
  const options = { store: folder, runId: 'run' };
  const first = openTrace(options);
  const reader = new TraceSpanReader();
  try {
    appendFileSync(first.file, span('old', 'old-generation') + '\n');
    const old = await reader.readTraceRunSummary(first.file);
    const oldSize = statSync(first.file).size;
    const next = openTrace(options);
    try {
      await runInTrace(next, async () => withSpanSync('new-generation', { fixture: 'x'.repeat(1024) }, () => {}));
      closeTrace(next);
      expect(statSync(next.file).size).toBeGreaterThan(oldSize);
      const latest = await reader.readTraceRunSummary(next.file);
      expect(latest).toEqual(summarizeTraceFile(next.file));
      expect(latest.report.names.map((one) => one.name).sort()).toEqual(['new-generation', 'trace.summary']);
      expect(old.report.names.map((one) => one.name)).toEqual(['old-generation']);
    } finally { closeTrace(next); }
  } finally {
    closeTrace(first);
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a hot hit does not wait behind a historical cold read', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'trace-reader-history-'));
  const hot = join(folder, 'hot.jsonl');
  const cold = join(folder, 'old.jsonl');
  const reader = new TraceSpanReader();
  try {
    writeFileSync(hot, span('active') + '\n');
    writeFileSync(cold, span('old', 'x'.repeat(2 * 1024 * 1024)) + '\n' + span('old-close', 'trace.summary') + '\n');
    const active = await reader.readTraceRunSummary(hot);
    let historicalDone = false;
    const historical = reader.readTraceRunSummary(cold, false).then((value) => {
      historicalDone = true;
      return value;
    });
    try {
      expect(await reader.readTraceRunSummary(hot)).toBe(active);
      expect(historicalDone).toBe(false);
    } finally { await historical; }
    expect((await historical).report.spanCount).toBe(2);
    expect(await reader.readTraceRunSummary(hot)).toBe(active);
    await expect(reader.readTraceRunSummary(join(folder, 'queued.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await reader.readTraceRunSummary(hot)).toBe(active);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('the reader refuses to publish a snapshot replaced during a cold scan', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'trace-reader-replaced-while-reading-'));
  const file = join(folder, 'run.jsonl');
  const replacement = join(folder, 'replacement');
  const reader = new TraceSpanReader((fd, chunk, offset, length, position) => {
    const bytes = readSync(fd, chunk, offset, length, position);
    if (position === 0 && length === 1024 * 1024) renameSync(replacement, file);
    return bytes;
  });
  try {
    writeFileSync(file, span('old', 'x'.repeat(2 * 1024 * 1024)) + '\n');
    writeFileSync(replacement, span('new', 'new-generation') + '\n');
    await expect(reader.readTraceRunSummary(file)).rejects.toThrow(`${file}:2: the trace changed during the read`);
    expect(await reader.readTraceRunSummary(file)).toEqual(summarizeTraceFile(file));
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
