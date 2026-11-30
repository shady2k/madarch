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
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { errorText } from '../model/error-text.js';
import { DEFAULT_RAW_DAYS, sweepRawTelemetry, type RawRetention } from './retention.js';
import { dirname, join, resolve } from 'node:path';
import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Attributes, type AttributeValue, type Span } from '@opentelemetry/api';
import { BasicTracerProvider, type ReadableSpan, type SpanProcessor } from '@opentelemetry/sdk-trace-base';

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
  buffer: string[];
  lines: number;
  closed: boolean;
  /** The pending batch flush, so a burst of spans costs one write rather than one per span (see `pushLine`). */
  flushSoon?: ReturnType<typeof setTimeout>;
}

/** The run a piece of work belongs to: a fill, a served session, a wiki server. */
const runStorage = new AsyncLocalStorage<TraceRun>();
/** The append handles follow one generation, even after another run replaces its path. */
const traceWriters = new WeakMap<TraceRun, { readonly local: number; readonly mirror: number | undefined }>();
/** The span that is open in this piece of work, for a span started without its parent named. */
const spanStorage = new AsyncLocalStorage<Span>();
/** The run a span was started under, so a span that outlives a nested run still lands in its own file. */
const spanRuns = new WeakMap<object, TraceRun>();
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

/** Writes what a run has buffered; a run whose file cannot be written is not the caller's to crash on. */
function flushRun(run: TraceRun): void {
  if (run.buffer.length === 0) return;
  const text = run.buffer.join('');
  run.buffer = [];
  const writer = traceWriters.get(run);
  if (writer === undefined) return;
  try { appendFileSync(writer.local, text, 'utf8'); } catch { /* the trace is evidence, not the work: a full disk must not fail a fill */ }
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
function otlpLine(span: ReadableSpan, run: TraceRun, startMemory: { rss: number; heap: number; at: number } | undefined, endMemory: { rss: number; heap: number }, peak: number | undefined): string {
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
    const run = runStorage.getStore() ?? latest;
    if (run !== undefined && !run.closed) spanRuns.set(span, run);
    spanStartMemory.set(span, { ...memory(), at: performance.now() });
  }

  onEnd(span: ReadableSpan): void {
    const run = spanRuns.get(span as unknown as object) ?? runStorage.getStore() ?? latest;
    if (run === undefined || run.closed) return;
    if (span.name === 'db.statement') run.statements += 1;
    if (span.name === 'db.transaction') {
      const statements = span.attributes['db.statements'];
      if (typeof statements === 'number') run.statements += statements;
    }
    const started = spanStartMemory.get(span as unknown as object);
    // The span's own window, read from the run's samples: a span whose start this processor never saw
    // (a library's) states the reading at its end alone.
    const peak = started === undefined ? undefined : Math.max(started.rss, peakBetween(run.samples, started.at, performance.now()));
    pushLine(run, otlpLine(span, run, started, memory(), peak));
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

/** Publishes an empty generation without truncating the file a reader or earlier writer holds. */
function publishTraceFile(file: string): number {
  const temp = join(dirname(file), `.trace-${randomUUID()}.tmp`);
  const fd = openSync(temp, 'ax');
  try {
    renameSync(temp, file);
    return fd;
  } catch (error) {
    closeTraceFile(fd);
    try { withSpanSync('fs.remove', { 'file.path': temp }, () => rmSync(temp, { force: true })); } catch { /* report the publication error */ }
    throw error;
  }
}

/** Opens one run's trace: its file starts empty and its lines are buffered. */
export function openTrace(options: { readonly store: string; readonly runId: string; readonly console?: boolean; readonly retention?: Partial<RawRetention>; readonly append?: boolean }): TraceRun {
  enabled = process.env['MADARCH_TRACE'] !== 'off';
  const folder = join(options.store, 'traces');
  withSpanSync('fs.mkdir', { 'file.path': folder }, () => mkdirSync(folder, { recursive: true }));
  const file = join(folder, traceFileName(options.runId));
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
  try {
    sweepRawTelemetry(options.store, { days: options.retention?.days ?? DEFAULT_RAW_DAYS, bytes: options.retention?.bytes ?? null, runs: options.retention?.runs ?? 20 }, Date.now(), file);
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
  const run: TraceRun = {
    runId: options.runId, store: options.store, file, logFile, startedAt: Date.now(), console: options.console === true,
    buffer: [], lines: 0, closed: !enabled, samples: [], statements: 0,
    ...(outputFile === undefined ? {} : { outputFile, outputLogFile }),
  };
  if (!enabled) closeTraceFile(local);
  else {
    traceWriters.set(run, { local, mirror });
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
  runStorage.run(run, () => withSpanSync('trace.summary', {
    'madarch.elapsed_ms': Date.now() - run.startedAt,
    'db.statement.count': run.statements,
  }, () => {}));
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
  if (latest === run) latest = undefined;
}

/** The trace open in this piece of work, when one is. */
export function currentTrace(): TraceRun | undefined {
  return runStorage.getStore() ?? latest;
}

/** The span open in this piece of work, when one is. */
export function currentSpan(): Span | undefined {
  return spanStorage.getStore();
}

/**
 * Runs `work` inside one span and answers what it answered. Every span carries
 * the process's RSS and heap at its start and its end; a failure marks the span
 * failed and is thrown on, never turned into a smaller answer.
 */
export async function withSpan<T>(name: string, attributes: SpanAttributes, work: (span: Span) => Promise<T> | T): Promise<T> {
  if (!enabled) return await work(NOOP_SPAN);
  const run = runStorage.getStore();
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
  const run = runStorage.getStore();
  if (run !== undefined && !run.closed) spanRuns.set(span, run);
  return span;
}

/** The synchronous form of `withSpan`, for a call that cannot wait: a child process read whole, a small git answer. */
export function withSpanSync<T>(name: string, attributes: SpanAttributes, work: (span: Span) => T): T {
  if (!enabled) return work(NOOP_SPAN);
  const run = runStorage.getStore();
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
