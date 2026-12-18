/**
 * One instrumentation layer (madarch-8bdc.2.5, item 1): every span of a run is
 * written as one JSON line under the store's `traces/` folder, in OpenTelemetry's
 * own field names, so a standard viewer loads it and `madarch trace` answers
 * where the time went.
 *
 * The spans come from the OpenTelemetry API's tracer. The SDK (pinned in
 * `package.json`, `@opentelemetry/sdk-trace-base`, checked under bun 1.4.2 before
 * it was added) batches them and hands them to a processor that writes the
 * OTLP JSON shape. A span carries its own duration (its start and end), the
 * rows or bytes it moved, and the process's RSS and heap at its start and its
 * end; it never carries a value a statement was given, a source line, a document
 * or a prompt.
 *
 * One run's trace is one file. Runs may nest (a server's session around a fill),
 * so the run a span belongs to is kept with the span when it starts, not read
 * again when it ends.
 *
 * Beside that offline sink stands OpenTelemetry's own exporter (ALX-3198): when
 * the environment names a collector — `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` or
 * `OTEL_EXPORTER_OTLP_ENDPOINT`, the standard variables its exporter reads — the
 * run's spans are also posted there by the SDK's `BatchSpanProcessor`. The sink
 * stays what the run's evidence is, written whatever the collector does: it is
 * the record a person reads offline, and its lines keep the fields
 * `src/obs/trace-report.ts` and `src/knowledge/logs.ts` read.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { errorText } from '../model/error-text.js';
import { DEFAULT_RAW_DAYS, forgetSideBytes, holdTraceWriter, isSweeping, releaseTraceWriter, sideBytesSinceWeigh, sweepRawTelemetry, type RawRetention } from './retention.js';
import { dirname, join, resolve } from 'node:path';
import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Attributes, type AttributeValue, type Span } from '@opentelemetry/api';
import { BasicTracerProvider, BatchSpanProcessor, type ReadableSpan, type SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';

/** What a span may record about itself: counts, sizes, names and paths, never a value or a text it moved. */
export type SpanAttributes = Readonly<Record<string, AttributeValue>>;


/** One trace of one run: its file, its log beside it, and its buffer of lines not yet written. */
/** One reading of the process's memory, at a moment of the run's own clock (`performance.now()`). */
interface MemorySample {
  readonly at: number;
  readonly rss: number;
  readonly heap: number;
}

/** How often a run samples the process's resident memory: fine enough to meet the peaks of a step. */
const MEMORY_SAMPLE_MS = 20;

export interface TraceRun {
  readonly runId: string;
  readonly store: string;
  readonly file: string;
  readonly logFile: string;
  /** Optional outside evidence, independent of the store's retention and lifetime. */
  readonly outputFile?: string;
  readonly outputLogFile?: string;
  /** Finished database statements belonging to this run, including failed statements. */
  statements: number;
  /** The process's memory over the run, one reading every `MEMORY_SAMPLE_MS`: what a span's peak is read from. */
  readonly samples: MemorySample[];
  /** The sampler, while the run is open. */
  timer?: ReturnType<typeof setInterval>;
  /** The flusher, so a running server's trace is readable while it runs, not only at its close. */
  flushTimer?: ReturnType<typeof setInterval>;
  /** The moment the run's trace was opened, in epoch milliseconds. */
  readonly startedAt: number;
  /** Whether log lines are printed to the process's own streams as they are written. */
  readonly console: boolean;
  /** The machine's bounds on the raw records of this store (decision 0039, item 33), read when the run opens. */
  readonly retention: RawRetention;
  /** The server replaces a full trace to keep recording current requests. A fill keeps its recorded run history. */
  readonly rolling: boolean;
  buffer: string[];
  lines: number;
  closed: boolean;
  /** Bytes actually appended to this run's trace (and its mirror, counted once): what the byte bound accounts for. */
  bytesWritten: number;
  /** Bytes of spans this run refused to write because the machine's byte bound was reached: never silently lost. */
  bytesDropped: number;
  /** Bytes retired through server trace rotation. */
  bytesRotated: number;
  /** Bytes written since the last retention sweep, so the bound applies while the run writes rather than at its next start. */
  bytesSinceSweep: number;
  /** The bytes the store's other records took at the last sweep: the room this run's own trace has left. */
  budgetBase: number;
  /** How many retention sweeps this run forced, and what they removed: evidence the bound was applied. */
  sweeps: number;
  /** The spans of this run that are not written at all: a boundary's aggregates and, past the byte bound, the rest. */
  aggregates: Map<string, Aggregate>;
  /** Whether the run is closing: its summary line is the accounting record and is written whatever the bound. */
  final: boolean;
  /** Whether this run writes every micro span on its own (`MADARCH_TRACE_DETAIL`), read once when it opens. */
  readonly detailed: boolean;
  /** Bytes already in the file when this attempt opened (0 unless `append: true`). */
  readonly openBytes: number;
  /** Per-attempt byte limit when no store-wide `retention.bytes` budget is configured. */
  readonly runByteLimit: number;
  /** Bytes in the current file, including any earlier attempt a queued retry appends to. */
  fileBytes: number;
  /** The pending batch flush, so a burst of spans costs one write rather than one per span (see `pushLine`). */
  flushSoon?: ReturnType<typeof setTimeout>;
  /** The standard OTLP exporter of this run, when the environment names a collector (`OTEL_EXPORTER_OTLP_ENDPOINT`). */
  network?: BatchSpanProcessor;
  /** What this run's close handed its collector, so a stop can wait for it: it never rejects, and its wait is bounded. */
  exportPending?: Promise<void>;
}

/**
 * One family of micro spans folded into the boundary that holds it: how often, how long, the rows and bytes it moved,
 * and its failures. Its dimensions are the span's name and the numeric attributes the call sites set — never a file
 * path or a statement's text, which would grow a key per call.
 */
interface Aggregate {
  count: number;
  totalMs: number;
  maxMs: number;
  errors: number;
  /** The numeric attributes summed over the family, by key (`db.rows`, `file.bytes`): a fixed set, not a key per call. */
  readonly numbers: Map<string, number>;
  /** The message of the first failure of the family, bounded: the count alone would not say what went wrong. */
  errorMessage?: string;
}

/** The run a piece of work belongs to: a fill, a served session, a wiki server. */
const runStorage = new AsyncLocalStorage<TraceRun | null>();
/** The append handles follow one generation, even after another run replaces its path. */
const traceWriters = new WeakMap<TraceRun, { readonly local: number; readonly mirror: number | undefined }>();
/** The span that is open in this piece of work, for a span started without its parent named. */
const spanStorage = new AsyncLocalStorage<Span>();
/** The run a span was started under, so a span that outlives a nested run still lands in its own file. */
const spanRuns = new WeakMap<object, TraceRun>();
/** The micro spans folded into one boundary span, by that span: written with it, one line for the whole family. */
const spanAggregates = new WeakMap<object, Map<string, Aggregate>>();
/** The process's memory when a span started: its end is read when it ends, whoever started it. */
const spanStartMemory = new WeakMap<object, { rss: number; heap: number; at: number }>();

/** The latest trace opened: the fallback for a span whose start was never seen (a span of a library). */
let latest: TraceRun | undefined;

/** One memory reading now, as the run's own clock states it. */
function sampleNow(): MemorySample {
  const used = process.memoryUsage();
  return { at: performance.now(), rss: used.rss, heap: used.heapUsed };
}

/**
 * The highest resident memory the process reached between two moments of the run, as the run's
 * samples state it. A span whose end no sample falls inside keeps the reading at the boundary it
 * did reach, so a short span still answers with a measured number.
 */
function peakBetween(samples: readonly MemorySample[], from: number, to: number): number {
  let peak = 0;
  for (let at = samples.length - 1; at >= 0; at -= 1) {
    const sample = samples[at]!;
    if (sample.at > to) continue;
    if (sample.at < from) break;
    if (sample.rss > peak) peak = sample.rss;
  }
  return peak;
}

/**
 * Whether spans are made at all. `MADARCH_TRACE=off` turns the layer off so the
 * same run can be measured with it and without it; nothing of the work changes,
 * only its record.
 */
let enabled = true;

/** What `work` is handed when the layer is off: the methods a caller uses, answering nothing. */
const NOOP_SPAN = {
  setAttribute: (): unknown => undefined,
  setAttributes: (): unknown => undefined,
  addEvent: (): unknown => undefined,
  addLink: (): unknown => undefined,
  setStatus: (): unknown => undefined,
  updateName: (): unknown => undefined,
  end: (): void => undefined,
  isRecording: (): boolean => false,
  recordException: (): void => undefined,
  spanContext: (): { traceId: string; spanId: string; traceFlags: number } => ({ traceId: '', spanId: '', traceFlags: 0 }),
} as unknown as Span;


/** A memory reading, kept for one millisecond: a span's start and end ask for it and both get the same cheap answer. */
let memoryAt = -1;
let memoryHeld: { rss: number; heap: number } = { rss: 0, heap: 0 };
function memory(): { rss: number; heap: number } {
  const now = performance.now();
  if (now - memoryAt < 1) return memoryHeld;
  const used = process.memoryUsage();
  memoryHeld = { rss: used.rss, heap: used.heapUsed };
  memoryAt = now;
  return memoryHeld;
}

/**
 * How long a finished span may wait for the write that states it: long enough that the spans of one request share
 * one write, short enough that a progress read after a request sees the whole page (10 ms, and a page's spans span
 * 150-250 ms, so it costs about ten writes a page instead of one a span).
 */
const TRACE_FLUSH_MS = 10;
/** How many lines one batch holds before it is written without waiting: a trace never grows the process unboundedly. */
const TRACE_BATCH_LINES = 256;
const DEFAULT_SERVER_TRACE_BYTES = 16 * 1024 * 1024;
const DEFAULT_RUN_TRACE_BYTES = 64 * 1024 * 1024;
/**
 * The spans that are one call among thousands — a file read, a stat, a statement — and are folded into the boundary
 * that holds them rather than written one line each (ALX-2182). A page issues fifty statements; a fill issues
 * hundreds of thousands of file reads and writes. The boundary states their count, their time, their rows and bytes
 * and their failures; the family's dimensions stay fixed, so the trace cannot grow a key per path or statement.
 *
 * A name left out stays its own span: a transaction, a plugin run and a step are boundaries themselves,
 * and a span of a library that starts without its parent keeps its own line.
 */
const AGGREGATED_SPANS: ReadonlySet<string> = new Set([
  'queue.job.read', 'queue.claim', 'db.run', 'db.statement', 'db.connection.wait', 'db.batch',
  'db.query', 'fs.read', 'fs.stat', 'fs.write', 'fs.mkdir', 'fs.remove', 'fs.readdir', 'fs.rename', 'fs.copy',
  // The two families a fill issues per batch and per assertion read: on the 2026 run they were 49 000 lines of the
  // 323 MB trace, and the approved plan folds them like the statements around them (ALX-2211, ALX-2182).
  'graph.records.batch', 'graph.assertions.read',
]);

/**
 * Whether every micro span is written on its own: the detailed record one request is diagnosed with. Off by default,
 * since the aggregate answers where the time and the bytes went; `MADARCH_TRACE_DETAIL=1` (or `MADARCH_TRACE=verbose`)
 * turns it on for the machine or the run being examined.
 */
function detailed(): boolean {
  const detail = process.env['MADARCH_TRACE_DETAIL'];
  return detail === '1' || detail === 'on' || detail === 'true' || process.env['MADARCH_TRACE'] === 'verbose';
}

/** The numeric attributes a micro span is opened with, already counted in its family's sums. */
function aggregateNumbersOf(attributes: SpanAttributes): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const [key, value] of Object.entries(attributes)) if (typeof value === 'number' && Number.isFinite(value)) numbers.set(key, value);
  return numbers;
}

/**
 * The handle a folded span's body is given: the attributes a call site sets are summed into the family, and nothing
 * of it reaches the trace on its own. It answers the part of the span surface the call sites use.
 */
function aggregateHandle(numbers: Map<string, number>, status: { errors: number; message?: string }): Span {
  const set = (key: string, value: unknown): void => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    numbers.set(key, (numbers.get(key) ?? 0) + value);
  };
  return {
    setAttribute: (key: string, value: unknown): unknown => { set(key, value); return undefined; },
    setAttributes: (attributes: Record<string, unknown>): unknown => { for (const [key, value] of Object.entries(attributes)) set(key, value); return undefined; },
    addEvent: (): unknown => undefined,
    addLink: (): unknown => undefined,
    setStatus: (held: { code?: number; message?: string }): unknown => {
      // A caller that reports a refusal without throwing still leaves its mark on the boundary's family.
      if (held?.code === SpanStatusCode.ERROR) { status.errors += 1; if (held.message !== undefined && status.message === undefined) status.message = held.message; }
      return undefined;
    },
    updateName: (): unknown => undefined,
    end: (): void => undefined,
    isRecording: (): boolean => true,
    recordException: (error: unknown): void => { status.errors += 1; if (status.message === undefined) status.message = errorText(error).slice(0, 200); },
    spanContext: (): { traceId: string; spanId: string; traceFlags: number } => ({ traceId: '', spanId: '', traceFlags: 0 }),
  } as unknown as Span;
}

/** Folds one finished micro span into the family its boundary holds; a run with no boundary open keeps it for its summary. */
function foldAggregate(run: TraceRun, boundary: Span | undefined, name: string, numbers: Map<string, number>, status: { errors: number; message?: string }, ms: number): void {
  if (name === 'db.statement') run.statements += 1;
  const bucket = boundary === undefined ? run.aggregates : (spanAggregates.get(boundary as unknown as object) ?? ((): Map<string, Aggregate> => {
    const created = new Map<string, Aggregate>();
    spanAggregates.set(boundary as unknown as object, created);
    return created;
  })());
  const held = bucket.get(name) ?? { count: 0, totalMs: 0, maxMs: 0, errors: 0, numbers: new Map<string, number>() };
  held.count += 1;
  held.totalMs += ms;
  if (ms > held.maxMs) held.maxMs = ms;
  held.errors += status.errors;
  if (status.message !== undefined && held.errorMessage === undefined) held.errorMessage = status.message;
  for (const [key, value] of numbers) held.numbers.set(key, (held.numbers.get(key) ?? 0) + value);
  bucket.set(name, held);
}

/**
 * The aggregate families as span attributes: `agg.<span name>.count`, `.ms`, `.max_ms`, `.errors` and one sum per
 * numeric attribute the family recorded. A fixed key per family, so the line stays one line however many calls it
 * stands for.
 */
function aggregateAttributes(bucket: Map<string, Aggregate>): { key: string; value: Record<string, unknown> }[] {
  const attributes: { key: string; value: Record<string, unknown> }[] = [];
  const whole = (value: number): Record<string, unknown> => Number.isInteger(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? { intValue: String(value) } : { doubleValue: value };
  for (const [name, held] of bucket) {
    const prefix = `agg.${name}`;
    attributes.push({ key: `${prefix}.count`, value: whole(held.count) });
    attributes.push({ key: `${prefix}.ms`, value: { doubleValue: Math.round(held.totalMs * 1000) / 1000 } });
    attributes.push({ key: `${prefix}.max_ms`, value: { doubleValue: Math.round(held.maxMs * 1000) / 1000 } });
    if (held.errors > 0) attributes.push({ key: `${prefix}.errors`, value: whole(held.errors) });
    if (held.errorMessage !== undefined) attributes.push({ key: `${prefix}.error`, value: { stringValue: held.errorMessage.slice(0, 200) } });
    // The family's own numeric attributes are summed under `attr.`: a count, a duration and a sum never collide.
    for (const [key, value] of held.numbers) attributes.push({ key: `${prefix}.attr.${key}`, value: whole(value) });
  }
  return attributes;
}

function pushLine(run: TraceRun, line: string): void {
  run.buffer.push(line);
  run.lines += 1;
  // Writing every span synchronously costs the work it measures: a page's 70 appends were over a second of the
  // process's own CPU in a profile (madarch-64o5.2 stage 2d). A batch is written once its timer fires, and a batch
  // that grows past the cap is written at once, so the buffer is bounded. A run's close and `forceFlush` write the
  // rest, and a progress read during a fill sees spans at most `TRACE_FLUSH_MS` old.
  if (run.buffer.length >= TRACE_BATCH_LINES) {
    if (run.flushSoon !== undefined) { clearTimeout(run.flushSoon); run.flushSoon = undefined; }
    flushRun(run);
    return;
  }
  if (run.flushSoon === undefined && !run.closed) {
    run.flushSoon = setTimeout(() => { run.flushSoon = undefined; flushRun(run); }, TRACE_FLUSH_MS);
    run.flushSoon.unref?.();
  }
}


/**
 * How many bytes a run may write before the store's retention is swept again, when the machine names a byte bound:
 * a sixteenth of the budget, so the bound is applied while the run writes rather than only at its next start, and a
 * sweep is rare enough that its folder scan is not the run's cost. A store with no byte bound sweeps on age and run
 * count alone, when a quarter of the run-count bound's worth of runs has come and gone — here, every 4 MiB.
 */
function sweepEvery(retention: RawRetention): number {
  return retention.bytes === null ? 4 * 1024 * 1024 : Math.max(16 * 1024, Math.floor(retention.bytes / 16));
}

/** Room for the span file after accounting for the rest of the store under a configured budget. */
function traceCapacity(run: TraceRun): number {
  if (run.retention.bytes === null) return run.rolling ? run.runByteLimit : run.openBytes + run.runByteLimit;
  return Math.max(0, run.retention.bytes - run.budgetBase - sideBytesSinceWeigh(run.file));
}

/** Pick whole lines when a batch will not fit. A rolling trace prefers the latest lines of the batch. */
function fittingLines(lines: string[], capacity: number, recent: boolean): { text: string; bytes: number; dropped: number } {
  const candidates = recent ? lines.toReversed() : lines;
  const accepted: string[] = [];
  let kept = 0;
  let dropped = 0;
  for (const line of candidates) {
    const bytes = Buffer.byteLength(line);
    if (bytes > capacity) {
      dropped += bytes;
      continue;
    }
    accepted.push(line);
    capacity -= bytes;
    kept += bytes;
  }
  return { text: (recent ? accepted.reverse() : accepted).join(''), bytes: kept, dropped };
}

/** Publish a new generation without redirecting a writer or reader that opened the previous inode. */
function rotateTrace(run: TraceRun, writer: { local: number; mirror: number | undefined }, lines: string[], capacity: number): boolean {
  try {
    const ownsFile = withSpanSync('trace.rotate', { 'file.path': run.file }, () => {
      const old = fstatSync(writer.local);
      const published = statSync(run.file);
      return old.dev === published.dev && old.ino === published.ino;
    });
    if (!ownsFile) return false;
    const recent = fittingLines(lines, capacity, true);
    const local = publishTraceFile(run.file, recent.text);
    closeTraceFile(writer.local);
    if (writer.mirror !== undefined) closeTraceFile(writer.mirror);
    let mirror: number | undefined;
    try {
      if (run.outputFile !== undefined) mirror = publishTraceFile(run.outputFile, recent.text);
    } catch { /* outside evidence must not fail the work */ }
    traceWriters.set(run, { local, mirror });
    run.bytesRotated += run.fileBytes;
    run.fileBytes = recent.bytes;
    run.bytesWritten += run.fileBytes;
    run.bytesDropped += recent.dropped;
    return true;
  } catch {
    // A failed publication keeps the existing generation, with the same append limit.
    return false;
  }
}

/** Writes what a run has buffered; a run whose file cannot be written is not the caller's to crash on. */
function flushRun(run: TraceRun): void {
  if (run.buffer.length === 0) return;
  const lines = run.buffer;
  run.buffer = [];
  const writer = traceWriters.get(run);
  if (writer === undefined) return;
  let text = lines.join('');
  let bytes = Buffer.byteLength(text);
  if (run.retention.bytes !== null && !run.final) {
    run.bytesSinceSweep += bytes;
    // Reserve only what could be appended to this generation before asking retention to remove other records.
    const appendCapacity = run.retention.bytes - run.fileBytes;
    const reserve = bytes <= appendCapacity ? bytes : fittingLines(lines, appendCapacity, false).bytes;
    const room = run.fileBytes + reserve > traceCapacity(run);
    if (run.bytesSinceSweep >= sweepEvery(run.retention) || room) {
      run.bytesSinceSweep = 0;
      run.sweeps += 1;
      try {
        const swept = sweepRawTelemetry(run.store, run.retention, Date.now(), run.file, reserve);
        run.budgetBase = Math.max(0, swept.keptBytes - run.fileBytes);
        forgetSideBytes(run.file);
      } catch { /* the raw record is evidence, not the work */ }
    }
  }
  const capacity = traceCapacity(run);
  if (!run.final && run.fileBytes + bytes > capacity) {
    const rolling = run.rolling && lines.some((line) => Buffer.byteLength(line) <= capacity);
    if (rolling && run.fileBytes > 0 && rotateTrace(run, writer, lines, capacity)) return;
    const accepted = fittingLines(lines, capacity - run.fileBytes, rolling && run.fileBytes === 0);
    run.bytesDropped += accepted.dropped;
    text = accepted.text;
    bytes = accepted.bytes;
  }
  if (bytes === 0) return;
  try {
    appendFileSync(writer.local, text, 'utf8');
    run.bytesWritten += bytes;
    run.fileBytes += bytes;
  } catch { /* the trace is evidence, not the work: a full disk must not fail a fill */ }
  if (writer.mirror !== undefined) {
    try { appendFileSync(writer.mirror, text, 'utf8'); } catch { /* outside evidence must not fail the work */ }
  }
}

function otlpValue(value: AttributeValue): Record<string, unknown> {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'number') return Number.isInteger(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? { intValue: String(value) } : { doubleValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map((one) => otlpValue(one ?? '')) } };
  return { stringValue: String(value) };
}

/** One span in OTLP's JSON field names, as one JSON line. */
function otlpLine(span: ReadableSpan, run: TraceRun, startMemory: { rss: number; heap: number; at: number } | undefined, endMemory: { rss: number; heap: number }, peak: number | undefined, aggregates: Map<string, Aggregate> | undefined): string {
  const parent = (span as unknown as { parentSpanContext?: { spanId?: string } }).parentSpanContext?.spanId;
  const nano = (time: readonly [number, number]): string => String(BigInt(time[0]) * 1_000_000_000n + BigInt(time[1]));
  const status = span.status;
  return `${JSON.stringify({
    traceId: span.spanContext().traceId,
    spanId: span.spanContext().spanId,
    ...(parent === undefined || parent === '' ? {} : { parentSpanId: parent }),
    name: span.name,
    kind: 'SPAN_KIND_INTERNAL',
    startTimeUnixNano: nano(span.startTime),
    endTimeUnixNano: nano(span.endTime),
    // Every span, whoever started it, states the process's memory at its start and its end.
    attributes: [
      ...Object.entries(span.attributes).filter(([key]) => !key.startsWith('process.rss.') && !key.startsWith('process.heap.')).map(([key, value]) => ({ key, value: otlpValue(value ?? '') })),
      // The micro spans this boundary held, folded into one family each (ALX-2182): count, time, rows and bytes, and
      // the failures, instead of one line per call.
      ...(aggregates === undefined ? [] : aggregateAttributes(aggregates)),
      { key: 'process.rss.start', value: { intValue: String(startMemory?.rss ?? endMemory.rss) } },
      { key: 'process.heap.start', value: { intValue: String(startMemory?.heap ?? endMemory.heap) } },
      { key: 'process.rss.end', value: { intValue: String(endMemory.rss) } },
      { key: 'process.heap.end', value: { intValue: String(endMemory.heap) } },
      // The highest resident memory the process reached while the span was open, sampled by the run: the
      // number a reader looks for when asking where the memory went (madarch-8bdc.2.5, item 4).
      { key: 'process.rss.peak', value: { intValue: String(peak ?? endMemory.rss) } },
    ],
    ...(span.events.length === 0 ? {} : { events: span.events.map((event) => ({ name: event.name, timeUnixNano: nano(event.time), ...(event.attributes === undefined ? {} : { attributes: Object.entries(event.attributes).map(([key, value]) => ({ key, value: otlpValue(value ?? '') })) }) })) }),
    ...(status.code === SpanStatusCode.UNSET ? {} : { status: { code: status.code === SpanStatusCode.OK ? 'STATUS_CODE_OK' : 'STATUS_CODE_ERROR', ...(status.message === undefined ? {} : { message: status.message }) } }),
    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'madarch' } }, { key: 'madarch.run', value: { stringValue: run.runId } }] },
  })}\n`;
}

/** Writes each finished span to the trace of the run it was started under. */
class JsonlSpanProcessor implements SpanProcessor {
  onStart(span: Span): void {
    const run = ambientTrace();
    if (run !== undefined && !run.closed) spanRuns.set(span, run);
    spanStartMemory.set(span, { ...memory(), at: performance.now() });
  }

  onEnd(span: ReadableSpan): void {
    // Writing the sink's own I/O spans back to it can cause another sweep or rotation with no new work.
    if (isSweeping() || span.name === 'trace.rotate') return;
    const run = spanRuns.get(span as unknown as object) ?? ambientTrace();
    if (run === undefined || run.closed) return;
    // The standard export is independent of the store's bounds: a collector states what a run did, not what the
    // machine kept, so it is fed before the sink decides whether it has room for the line.
    try { run.network?.onEnd(span); } catch { /* the collector is not the work */ }
    // Only the accounting record may pass the bound while a run closes: its summary line, and no span beside it.
    if (run.final && span.name !== 'trace.summary') return;
    if (span.name === 'db.statement' && span.attributes['micro.failed'] !== true) run.statements += 1;
    if (span.name === 'db.transaction') {
      const statements = span.attributes['db.statements'];
      if (typeof statements === 'number') run.statements += statements;
    }
    const started = spanStartMemory.get(span as unknown as object);
    // The span's own window, read from the run's samples: a span whose start this processor never saw
    // (a library's) states the reading at its end alone.
    const peak = started === undefined ? undefined : Math.max(started.rss, peakBetween(run.samples, started.at, performance.now()));
    const aggregates = spanAggregates.get(span as unknown as object);
    if (aggregates !== undefined) spanAggregates.delete(span as unknown as object);
    pushLine(run, otlpLine(span, run, started, memory(), peak, aggregates));
  }

  forceFlush(): Promise<void> {
    if (latest !== undefined) flushRun(latest);
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    if (latest !== undefined) flushRun(latest);
    return Promise.resolve();
  }
}

/**
 * The collector the environment names, if it names one: OpenTelemetry's own variables, read by its own exporter, so a
 * deployment points madarch at its collector with no madarch-specific setting. `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`
 * states the traces route itself; `OTEL_EXPORTER_OTLP_ENDPOINT` is the base every signal is sent under.
 */
function otlpConfigured(): boolean {
  for (const name of ['OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', 'OTEL_EXPORTER_OTLP_ENDPOINT']) {
    const value = process.env[name];
    if (value !== undefined && value !== '') return true;
  }
  return false;
}

/**
 * One run's standard OTLP export: the SDK's own batching exporter, beside the offline evidence sink rather than in
 * place of it. A span is posted to the collector while the run writes its line to the store; a collector that is down
 * or slow costs the run nothing, since the sink is what the run's record is.
 */
function networkExporter(): BatchSpanProcessor | undefined {
  if (!enabled || !otlpConfigured()) return undefined;
  try { return new BatchSpanProcessor(new OTLPTraceExporter()); } catch { return undefined; }
}

let provider: BasicTracerProvider | undefined;
function tracerOf(): ReturnType<BasicTracerProvider['getTracer']> {
  if (provider === undefined) {
    provider = new BasicTracerProvider({ spanProcessors: [new JsonlSpanProcessor()] });
    trace.setGlobalTracerProvider(provider);
  }
  return provider.getTracer('madarch', '1.0.0');
}

/** How a run id becomes a file name's stem: every character a path would read as a separator is one dash. */
export function traceStem(runId: string): string {
  return runId.replace(/[^A-Za-z0-9._-]/gu, '-');
}

/** The trace file of one run, beside its log and its agent exchanges. */
function traceFileName(runId: string): string {
  return `${traceStem(runId)}.jsonl`;
}

function closeTraceFile(fd: number): void {
  try { closeSync(fd); } catch { /* evidence loss must not fail the work */ }
}

/** Publishes a complete generation without truncating the file a reader or earlier writer holds. */
function publishTraceFile(file: string, initial = ''): number {
  const temp = join(dirname(file), `.trace-${randomUUID()}.tmp`);
  const fd = openSync(temp, 'ax');
  try {
    if (initial !== '') appendFileSync(fd, initial, 'utf8');
    renameSync(temp, file);
    return fd;
  } catch (error) {
    closeTraceFile(fd);
    try { withSpanSync('fs.remove', { 'file.path': temp }, () => rmSync(temp, { force: true })); } catch { /* report the publication error */ }
    throw error;
  }
}

/** Opens one run's trace: its file starts empty and its lines are buffered. */
export function openTrace(options: { readonly store: string; readonly runId: string; readonly console?: boolean; readonly retention?: Partial<RawRetention>; readonly append?: boolean; readonly rolling?: boolean; readonly maxBytes?: number }): TraceRun {
  enabled = process.env['MADARCH_TRACE'] !== 'off';
  const folder = join(options.store, 'traces');
  withSpanSync('fs.mkdir', { 'file.path': folder }, () => mkdirSync(folder, { recursive: true }));
  const file = join(folder, traceFileName(options.runId));
  if (options.maxBytes !== undefined && (!Number.isInteger(options.maxBytes) || options.maxBytes < 1)) {
    throw new Error(`${resolve(file)}:1: trace maxBytes must be a positive integer (got ${String(options.maxBytes)})`);
  }
  const runByteLimit = options.maxBytes ?? (options.rolling === true ? DEFAULT_SERVER_TRACE_BYTES : DEFAULT_RUN_TRACE_BYTES);
  const logFile = join(folder, `${traceStem(options.runId)}.log.jsonl`);
  // Queued retries retain the run's earlier evidence; other callers start a new generation.
  const local = withSpanSync('fs.write', { 'file.path': file, 'file.bytes': 0 }, () => options.append ? openSync(file, 'a') : publishTraceFile(file));
  try {
    withSpanSync('fs.write', { 'file.path': logFile, 'file.bytes': 0 }, () => writeFileSync(logFile, '', { encoding: 'utf8', flag: options.append ? 'a' : 'w' }));
  } catch (error) {
    closeTraceFile(local);
    throw error;
  }
  // Retention (decision 0039, item 33): the machine's age, byte and run bounds, the oldest records first — the
  // raw streams are evidence of a run, not an archive, and the durable results are the graph's.
  const retention: RawRetention = { days: options.retention?.days ?? DEFAULT_RAW_DAYS, bytes: options.retention?.bytes ?? null, runs: options.retention?.runs ?? 20 };
  let budgetBase = 0;
  // A retry appends to the generation before it: the file it opens already holds bytes the bound must weigh.
  const openBytes = options.append
    ? withSpanSync('fs.stat', { 'file.path': file }, () => { try { return statSync(file).size; } catch { return 0; } })
    : 0;
  try {
    const swept = sweepRawTelemetry(options.store, retention, Date.now(), file);
    // The room this run's own trace has under the machine's byte bound: what the store kept, less this file.
    budgetBase = Math.max(0, swept.keptBytes - openBytes);
  } catch { /* the raw record is evidence, not the work: a retention that cannot run fails no fill */ }
  const output = process.env['MADARCH_TRACE_OUTPUT'];
  let outputFile: string | undefined;
  let outputLogFile: string | undefined;
  let mirror: number | undefined;
  if (enabled && output !== undefined && output !== '') {
    try {
      mkdirSync(output, { recursive: true });
      const target = join(output, traceFileName(options.runId));
      const targetLog = join(output, `${traceStem(options.runId)}.log.jsonl`);
      // Pointing at the store's own trace directory must not double every record.
      if (resolve(target) !== resolve(file)) {
        mirror = options.append ? openSync(target, 'a') : publishTraceFile(target);
        writeFileSync(targetLog, '', { encoding: 'utf8', flag: options.append ? 'a' : 'w' });
        outputFile = target;
        outputLogFile = targetLog;
      }
    } catch {
      if (mirror !== undefined) closeTraceFile(mirror);
      mirror = undefined;
    }
  }
  const network = networkExporter();
  const run: TraceRun = {
    runId: options.runId, store: options.store, file, logFile, startedAt: Date.now(), console: options.console === true,
    retention, rolling: options.rolling === true, buffer: [], lines: 0, closed: !enabled, samples: [], statements: 0,
    bytesWritten: 0, bytesDropped: 0, bytesRotated: 0, bytesSinceSweep: 0, budgetBase, sweeps: 0, aggregates: new Map(), final: false, fileBytes: openBytes,
    openBytes, runByteLimit, detailed: detailed(),
    ...(outputFile === undefined ? {} : { outputFile, outputLogFile }),
    ...(network === undefined ? {} : { network }),
  };
  if (!enabled) { closeTraceFile(local); releaseTraceWriter(file); }
  else {
    traceWriters.set(run, { local, mirror });
    // No sweep removes this file, its log or its side folders while this writer holds them (ALX-2211).
    holdTraceWriter(file);
    // The run samples the process's memory as it goes: a span's peak is the highest reading of its
    // own window, never the two readings at its ends, which miss what a step reached in between.
    run.samples.push(sampleNow());
    run.timer = setInterval(() => { run.samples.push(sampleNow()); }, MEMORY_SAMPLE_MS);
    run.timer.unref?.();
    run.flushTimer = setInterval(() => flushRun(run), 1_000);
    run.flushTimer.unref?.();
  }
  latest = enabled ? run : undefined;
  return run;
}

/** Runs `work` as part of one trace: every span started inside lands in that run's file. */
export function runInTrace<T>(run: TraceRun, work: () => Promise<T>): Promise<T> {
  return enabled ? runStorage.run(run, work) : work();
}

/** Ends a run's trace: what is buffered is written, and later spans of the run are dropped rather than written after its end. */
export function closeTrace(run: TraceRun): void {
  if (run.closed) return;
  if (run.flushSoon !== undefined) { clearTimeout(run.flushSoon); run.flushSoon = undefined; }
  // What the run buffered is written under the bound it lived under; only the summary below is written past it.
  flushRun(run);
  // The run's own aggregates (the micro spans no boundary held) and its byte accounting are stated once, on the
  // summary line: what it wrote, what the machine's bound made it drop, and how many sweeps applied it.
  const summary: Record<string, number> = {
    'madarch.elapsed_ms': Date.now() - run.startedAt,
    'db.statement.count': run.statements,
    'trace.bytes.written': run.bytesWritten,
    'trace.bytes.dropped': run.bytesDropped,
    'trace.retention.sweeps': run.sweeps,
  };
  if (run.rolling) summary['trace.bytes.rotated'] = run.bytesRotated;
  // A run with no boundary at all still states what its micro spans did.
  for (const [name, held] of run.aggregates) {
    summary[`agg.${name}.count`] = held.count;
    summary[`agg.${name}.ms`] = Math.round(held.totalMs * 1000) / 1000;
    summary[`agg.${name}.max_ms`] = Math.round(held.maxMs * 1000) / 1000;
    if (held.errors > 0) summary[`agg.${name}.errors`] = held.errors;
    for (const [key, value] of held.numbers) summary[`agg.${name}.attr.${key}`] = value;
  }
  // The summary is the run's accounting record — what it wrote, what the bound made it drop, how many sweeps applied
  // it — so it is written whatever the byte bound, one line past it at most.
  run.final = true;
  runStorage.run(run, () => withSpanSync('trace.summary', summary, () => {}));
  if (run.timer !== undefined) { clearInterval(run.timer); run.timer = undefined; }
  if (run.flushTimer !== undefined) { clearInterval(run.flushTimer); run.flushTimer = undefined; }
  if (run.flushSoon !== undefined) { clearTimeout(run.flushSoon); run.flushSoon = undefined; }
  flushRun(run);
  run.closed = true;
  const writer = traceWriters.get(run);
  if (writer !== undefined) {
    traceWriters.delete(run);
    closeTraceFile(writer.local);
    if (writer.mirror !== undefined) closeTraceFile(writer.mirror);
  }
  releaseTraceWriter(run.file);
  // The collector receives what the run batched: the SDK exporter flushes and closes its own queue. A collector that
  // refuses the batch rejects that promise — an `OTLPExporterError` on an HTTP 400 — and telemetry never changes what
  // the work answered, nor a process's exit code: the rejection is taken here, and what a stop may still wait for is
  // kept as an answer that never fails (ALX-3198).
  if (run.network !== undefined) {
    const network = run.network;
    run.exportPending = Promise.resolve().then(() => network.shutdown()).then(() => undefined, () => undefined);
  }
  if (latest === run) latest = undefined;
}

/**
 * How long a close waits for a run's spans to reach its collector: one request on a local network answers in
 * milliseconds, and a collector that is down must never hold a stopping process open. A span still queued when the
 * bound elapses is dropped from the network copy — the run's sink holds it, and that is the record the run owes.
 */
const TRACE_EXPORT_FLUSH_MS = 2_000;

/**
 * Waits, at most `boundMs`, for what a closed run's collector export still owes. A process that stops and then calls
 * `process.exit` (`src/product-wiki/serve.ts`, after `Server.stop`) ends with the batch still in the socket unless its
 * stop waits here first; the bound is what keeps a down collector from holding the stop.
 */
export async function flushTraceExport(run: TraceRun | undefined, boundMs: number = TRACE_EXPORT_FLUSH_MS): Promise<void> {
  const pending = run?.exportPending;
  if (pending === undefined) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, boundMs);
    timer.unref?.();
  });
  try { await Promise.race([pending, bound]); } finally { if (timer !== undefined) clearTimeout(timer); }
}

/** The trace this piece of work is bound to, without the ambient fallback: what work started here belongs to. */
export function traceContext(): TraceRun | undefined {
  return runStorage.getStore() ?? undefined;
}

/**
 * Runs `work` in a captured trace context. `undefined` keeps it out of every trace, including one opened after it was
 * captured: background work belongs to the work that started it, never to whichever trace happens to be open later.
 */
export function withTraceContext<T>(run: TraceRun | undefined, work: () => T): T {
  return enabled ? runStorage.run(run ?? null, work) : work();
}

/** The trace open in this piece of work, when one is; a detached piece of work has none. */
function ambientTrace(): TraceRun | undefined {
  const held = runStorage.getStore();
  return held === undefined ? latest : held ?? undefined;
}

export function currentTrace(): TraceRun | undefined {
  return ambientTrace();
}

/** The span open in this piece of work, when one is. */
export function currentSpan(): Span | undefined {
  return spanStorage.getStore();
}

/**
 * Runs `work` inside one span and answers what it answered. Every span carries
 * the process's RSS and heap at its start and its end; a failure marks the span
 * failed and is thrown on, never turned into a smaller answer.
 *
 * A micro span (see `AGGREGATED_SPANS`) is folded into the boundary open here rather than written on its own: its
 * body is given a handle that sums its numbers, and one line per boundary states the family's count, time and
 * failures. A failure keeps its own line, so no error is ever hidden inside a count.
 */
export async function withSpan<T>(name: string, attributes: SpanAttributes, work: (span: Span) => Promise<T> | T): Promise<T> {
  if (!enabled) return await work(NOOP_SPAN);
  const run = currentTrace();
  if (run !== undefined && !run.closed && !run.detailed && AGGREGATED_SPANS.has(name)) {
    // The numbers a call site states when it opens the span are part of the family too (ALX-2211): `fs.write` hands
    // its byte count at the open, and a reader asking where the bytes went must find it in the aggregate.
    const numbers = aggregateNumbersOf(attributes);
    const status: { errors: number; message?: string } = { errors: 0 };
    const handle = aggregateHandle(numbers, status);
    const started = performance.now();
    try {
      const answer = await work(handle);
      foldAggregate(run, spanStorage.getStore(), name, numbers, status, performance.now() - started);
      return answer;
    } catch (error) {
      const ms = performance.now() - started;
      status.errors += 1;
      if (status.message === undefined) status.message = errorText(error).slice(0, 200);
      foldAggregate(run, spanStorage.getStore(), name, numbers, status, ms);
      failedMicroSpan(run, name, attributes, numbers, error, ms);
      throw error;
    }
  }
  const parent = spanStorage.getStore();
  const tracer = tracerOf();
  const span = tracer.startSpan(name, {
    kind: SpanKind.INTERNAL,
    attributes: attributes as Attributes,
  }, parent === undefined ? ROOT_CONTEXT : trace.setSpan(ROOT_CONTEXT, parent));
  if (run !== undefined && !run.closed) spanRuns.set(span, run);
  try {
    return await spanStorage.run(span, () => work(span));
  } catch (error) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: errorText(error).slice(0, 200) });
    throw error;
  } finally {
    span.end();
  }
}

/**
 * A span the caller ends itself: for a body whose work is reached from a callback of its own — an `await` inside a `try`
 * that also holds the outside call — where `withSpan`'s callback would put the call outside the span. Ended in `finally`.
 */
export function startSpan(name: string, attributes: SpanAttributes): Span {
  if (!enabled) return NOOP_SPAN;
  const parent = spanStorage.getStore();
  const span = tracerOf().startSpan(name, { kind: SpanKind.INTERNAL, attributes: attributes as Attributes }, parent === undefined ? ROOT_CONTEXT : trace.setSpan(ROOT_CONTEXT, parent));
  const run = runStorage.getStore() ?? undefined;
  if (run !== undefined && !run.closed) spanRuns.set(span, run);
  return span;
}

/** The synchronous form of `withSpan`, for a call that cannot wait: a child process read whole, a small git answer. */
export function withSpanSync<T>(name: string, attributes: SpanAttributes, work: (span: Span) => T): T {
  if (!enabled) return work(NOOP_SPAN);
  const run = currentTrace();
  if (run !== undefined && !run.closed && !run.detailed && AGGREGATED_SPANS.has(name)) {
    // The numbers a call site states when it opens the span are part of the family too (ALX-2211): `fs.write` hands
    // its byte count at the open, and a reader asking where the bytes went must find it in the aggregate.
    const numbers = aggregateNumbersOf(attributes);
    const status: { errors: number; message?: string } = { errors: 0 };
    const handle = aggregateHandle(numbers, status);
    const started = performance.now();
    try {
      const answer = work(handle);
      foldAggregate(run, spanStorage.getStore(), name, numbers, status, performance.now() - started);
      return answer;
    } catch (error) {
      const ms = performance.now() - started;
      status.errors += 1;
      if (status.message === undefined) status.message = errorText(error).slice(0, 200);
      foldAggregate(run, spanStorage.getStore(), name, numbers, status, ms);
      failedMicroSpan(run, name, attributes, numbers, error, ms);
      throw error;
    }
  }
  const parent = spanStorage.getStore();
  const span = tracerOf().startSpan(name, { kind: SpanKind.INTERNAL, attributes: attributes as Attributes }, parent === undefined ? ROOT_CONTEXT : trace.setSpan(ROOT_CONTEXT, parent));
  if (run !== undefined && !run.closed) spanRuns.set(span, run);
  try {
    return spanStorage.run(span, () => work(span));
  } catch (error) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: errorText(error).slice(0, 200) });
    throw error;
  } finally {
    span.end();
  }
}

/**
 * A micro span that failed keeps its own line: the family's count says how often, and this says what went wrong and
 * where — every error of the run stays in the record, whatever the family around it.
 */
function failedMicroSpan(run: TraceRun, name: string, attributes: SpanAttributes, numbers: Map<string, number>, error: unknown, ms: number): void {
  try {
    const parent = spanStorage.getStore();
    const held: Record<string, AttributeValue> = { ...attributes, 'micro.failed': true };
    for (const [key, value] of numbers) held[key] = value;
    const span = tracerOf().startSpan(name, {
      kind: SpanKind.INTERNAL, attributes: held as Attributes, startTime: new Date(Date.now() - Math.max(0, ms)),
    }, parent === undefined ? ROOT_CONTEXT : trace.setSpan(ROOT_CONTEXT, parent));
    spanRuns.set(span, run);
    span.setStatus({ code: SpanStatusCode.ERROR, message: errorText(error).slice(0, 200) });
    span.end();
  } catch { /* the record is evidence, not the work: failing to state a failure must not replace it */ }
}

/** Adds one attribute to the span open here, when one is: a span that recorded what it moved says so without a second span. */
export function annotateSpan(attributes: SpanAttributes): void {
  const span = spanStorage.getStore();
  if (span === undefined) return;
  for (const [key, value] of Object.entries(attributes)) span.setAttribute(key, value);
}

/** The path for an exact run id as listed by `traceFiles`, without scanning other runs. */
export function traceFileOf(store: string, runId: string): string | undefined {
  if (traceStem(runId) !== runId || runId.endsWith('.log')) return undefined;
  return join(store, 'traces', traceFileName(runId));
}

/** The trace files a store holds, newest first. */
export function traceFiles(store: string): { file: string; runId: string; modifiedAt: number }[] {
  return withSpanSync('trace.files', { 'file.path': store }, () => {
    const folder = join(store, 'traces');
    let names: string[];
    try { names = withSpanSync('fs.readdir', { 'file.path': folder }, (held) => { const found = readdirSync(folder); held.setAttribute('file.entries', found.length); return found; }); } catch { return []; }
    return names
      .filter((name) => name.endsWith('.jsonl') && !name.endsWith('.log.jsonl'))
      .map((name) => {
        const file = join(folder, name);
        return { file, runId: name.slice(0, -'.jsonl'.length), modifiedAt: withSpanSync('fs.stat', { 'file.path': file }, () => { try { return statSync(file).mtimeMs; } catch { return 0; } }) };
      })
      .sort((left, right) => right.modifiedAt - left.modifiedAt || (left.runId < right.runId ? 1 : left.runId > right.runId ? -1 : 0));
  });
}
