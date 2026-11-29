/**
 * What one run's trace says about its time (madarch-8bdc.2.5, item 2): the wall
 * clock, the span names that took the most time of their own, the spans that
 * grew the process most, the time no span covers, and the slowest single spans.
 *
 * It reads the JSON lines of a trace and nothing else: no store, no database,
 * no second record of the run. `madarch trace` prints this report, and the
 * wiki's run page asks the same function for the same numbers.
 *
 * Self time is a span's own duration less its children's: the time a name is
 * responsible for, summed over the spans of that name. Uncovered time is the
 * wall clock with no span open under the run's own span — a stretch nothing
 * records, which is a defect of the instrumentation, not a fact about the
 * work.
 *
 * The run page reads a trace while the fill appends to it, on every status
 * poll. The file is read in small fixed chunks (a reusable 1 MiB buffer, one
 * `readSync` pass per chunk, lines split on 0x0a carried across chunk
 * boundaries), and the summary is folded in two passes over the lines without
 * retaining a `TraceSpan` per line: pass 1 collects the parent ids, the span
 * count, the clock bounds and the `agent.usage` turns; pass 2 keeps a node
 * entry only for spans that are parents, carry a step name or are roots, and
 * folds pure leaves into their parent's aggregates on the spot. A live file's
 * incomplete trailing line stays unread until its writer completes it.
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { raise } from '../model/raise.js';
import { traceFiles, withSpanSync } from './trace.js';

/** One span as a trace line states it: OTLP's names, times in milliseconds. */
export interface TraceSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | undefined;
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly failed: boolean;
}

/** One name's share of the run: how many spans it took, their own time, and what part of the wall clock that is. */
interface NameShare {
  readonly name: string;
  readonly count: number;
  readonly selfMs: number;
  readonly percent: number;
}

/** One span that made the process grow, as its start and end RSS state. */
interface MemoryGrowth {
  readonly name: string;
  readonly spanId: string;
  readonly rssStart: number;
  readonly rssEnd: number;
  readonly growth: number;
}

/** One stretch of the run no leaf span covers. */
interface UncoveredGap {
  readonly atMs: number;
  readonly ms: number;
}

/** One kind, field and model as the run's `agent.usage` spans state it, summed over the turns that spent on it. */
export interface AgentUsageLine {
  readonly kind: string;
  readonly field: string;
  /** The model the adapter named; `''` when it named none. */
  readonly model: string;
  readonly plugin: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** The tokens the agent wrote into its cache: counted by a token cap (owner's decision, 2026-11-15). */
  readonly cachedWriteTokens: number;
  /** The tokens the agent read back from its cache: shown, never counted by a token cap. */
  readonly cachedReadTokens: number;
  /** The tokens the agent reported for the line: the largest of its total and the sum of its parts. */
  readonly totalTokens: number;
  readonly cost: readonly { readonly currency: string; readonly amount: number }[];
  readonly turns: number;
  /** The bound that ended this line's run, and which declaration it was. */
  readonly stopped: { readonly bound: 'tokens' | 'cost'; readonly scope: 'plugin' | 'run' } | null;
}

/** What the run's model calls cost, as its `agent.usage` spans state it (madarch-stm0.4, decision 0035, item 22). */
export interface AgentUsageReport {
  readonly lines: readonly AgentUsageLine[];
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedWriteTokens: number;
  readonly cachedReadTokens: number;
  readonly totalTokens: number;
  readonly cost: readonly { readonly currency: string; readonly amount: number }[];
  readonly turns: number;
  /** The bounds the run crossed, in the order the spans were written. */
  readonly stops: readonly { readonly kind: string; readonly field: string; readonly model: string; readonly bound: 'tokens' | 'cost'; readonly scope: 'plugin' | 'run' }[];
}

/** The whole answer. */
export interface TraceReport {
  readonly file: string;
  readonly runId: string;
  readonly spanCount: number;
  /** The run's wall clock: the earliest span's start to the last span's end. */
  readonly wallMs: number;
  readonly names: readonly NameShare[];
  readonly memory: readonly MemoryGrowth[];
  /** The time outside every leaf span, and where it is. */
  readonly uncoveredMs: number;
  readonly uncoveredPercent: number;
  readonly gaps: readonly UncoveredGap[];
  readonly slowest: readonly { readonly name: string; readonly spanId: string; readonly ms: number }[];
  /** What the run's model calls cost, per kind, field and model; empty for a run that made none (madarch-stm0.4). */
  readonly agentUsage: AgentUsageReport;
}

/** One number a span states, or 0 when it states none. */
function spanNumber(attributes: Readonly<Record<string, unknown>>, name: string): number {
  const held = attributes[name];
  return typeof held === 'number' && Number.isFinite(held) ? held : 0;
}

/**
 * The run's model calls as its `agent.usage` spans state them (madarch-stm0.4): each span carries one turn's increment,
 * never a cumulative total, so the report adds the spans and never a store. A line is one kind, field and model; the
 * tokens are the largest of the span's total and the sum of its parts, the same reading the meter bounds by.
 *
 * A turn that has not answered yet states its charges as provisional spans (`agent.estimate`, one per charge, madarch-rcyu,
 * review ALX-2032), and the turn's own span answers it, stating what the turn added to its row. A turn is counted once:
 * the answering span, when there is one, and the provisional spans only for a turn still open, which counts no turn yet.
 * The spans that state one turn are told apart by `agent.turn`, or by the span itself for a trace that names none.
 */
export function agentUsageOf(spans: readonly { readonly name: string; readonly spanId?: string; readonly attributes: Readonly<Record<string, unknown>> }[]): AgentUsageReport {
  interface Held { kind: string; field: string; model: string; plugin: string; input: number; output: number; cacheWrite: number; cacheRead: number; total: number; cost: Map<string, number>; turns: number; stopped: AgentUsageLine['stopped'] }
  /** One turn's spend so far: what its provisional charges say, until its own span answers it. */
  interface Turn { readonly line: string; readonly cost: Map<string, number>; input: number; output: number; cacheWrite: number; cacheRead: number; total: number; answered: boolean }
  const lines = new Map<string, Held>();
  const turns = new Map<string, Turn>();
  const stops: { kind: string; field: string; model: string; bound: 'tokens' | 'cost'; scope: 'plugin' | 'run' }[] = [];
  for (const span of spans) {
    if (span.name !== 'agent.usage') continue;
    const kind = typeof span.attributes['agent.kind'] === 'string' ? span.attributes['agent.kind'] : '';
    const field = typeof span.attributes['agent.field'] === 'string' ? span.attributes['agent.field'] : '';
    const model = typeof span.attributes['agent.model'] === 'string' ? span.attributes['agent.model'] : '';
    const plugin = typeof span.attributes['agent.plugin'] === 'string' ? span.attributes['agent.plugin'] : '';
    const key = `${kind}\u0000${field}\u0000${model}`;
    const held = lines.get(key) ?? { kind, field, model, plugin, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0, cost: new Map<string, number>(), turns: 0, stopped: null };
    lines.set(key, held);
    const input = spanNumber(span.attributes, 'agent.tokens.input');
    const output = spanNumber(span.attributes, 'agent.tokens.output');
    const cacheWrite = spanNumber(span.attributes, 'agent.tokens.cache_write');
    const cacheRead = spanNumber(span.attributes, 'agent.tokens.cache_read');
    const total = Math.max(spanNumber(span.attributes, 'agent.tokens.total'), input + output);
    const provisional = span.attributes['agent.estimate'] === true;
    const named = typeof span.attributes['agent.turn'] === 'string' ? span.attributes['agent.turn'] : span.spanId;
    const turnKey = `${key}\u0000${named}`;
    const turn = turns.get(turnKey) ?? { line: key, cost: new Map<string, number>(), input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0, answered: false };
    turns.set(turnKey, turn);
    // The turn's own span answers it: what the stream charged before it was only the provisional figure, and it stops
    // standing the moment the turn states its own increment — the estimate is reconciled by the report, never added to it.
    if (!provisional && !turn.answered) {
      turn.answered = true;
      turn.input = 0; turn.output = 0; turn.cacheWrite = 0; turn.cacheRead = 0; turn.total = 0;
      turn.cost.clear();
    }
    if (provisional && turn.answered) continue;
    turn.input += input;
    turn.output += output;
    turn.cacheWrite += cacheWrite;
    turn.cacheRead += cacheRead;
    turn.total += total;
    for (const [name, value] of Object.entries(span.attributes)) {
      if (!name.startsWith('agent.cost.') || typeof value !== 'number') continue;
      const currency = name.slice('agent.cost.'.length);
      turn.cost.set(currency, (turn.cost.get(currency) ?? 0) + value);
    }
    const bound = span.attributes['agent.bound.stop'];
    const scope = span.attributes['agent.bound.scope'];
    if ((bound === 'tokens' || bound === 'cost') && (scope === 'plugin' || scope === 'run')) {
      held.stopped = { bound, scope };
      stops.push({ kind, field, model, bound, scope });
    }
  }
  for (const turn of turns.values()) {
    const held = lines.get(turn.line);
    if (held === undefined) continue;
    held.input += turn.input;
    held.output += turn.output;
    held.cacheWrite += turn.cacheWrite;
    held.cacheRead += turn.cacheRead;
    held.total += turn.total;
    for (const [currency, amount] of turn.cost) held.cost.set(currency, (held.cost.get(currency) ?? 0) + amount);
    // A turn that has not answered has spent, and it is no turn yet: it counts when its own span lands.
    if (turn.answered) held.turns += 1;
  }
  const ordered = [...lines.values()].sort((left, right) => (left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0)
    || (left.field < right.field ? -1 : left.field > right.field ? 1 : 0)
    || (left.model < right.model ? -1 : left.model > right.model ? 1 : 0));
  const money = (held: readonly Held[]): { currency: string; amount: number }[] => {
    const byCurrency = new Map<string, number>();
    for (const line of held) for (const [currency, amount] of line.cost) byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + amount);
    return [...byCurrency.entries()].map(([currency, amount]) => ({ currency, amount: Number(amount.toFixed(6)) })).sort((left, right) => (left.currency < right.currency ? -1 : left.currency > right.currency ? 1 : 0));
  };
  return {
    lines: ordered.map((line) => ({
      kind: line.kind, field: line.field, model: line.model, plugin: line.plugin,
      inputTokens: line.input, outputTokens: line.output, cachedWriteTokens: line.cacheWrite, cachedReadTokens: line.cacheRead, totalTokens: line.total,
      cost: money([line]), turns: line.turns, stopped: line.stopped,
    })),
    inputTokens: ordered.reduce((sum, line) => sum + line.input, 0),
    outputTokens: ordered.reduce((sum, line) => sum + line.output, 0),
    cachedWriteTokens: ordered.reduce((sum, line) => sum + line.cacheWrite, 0),
    cachedReadTokens: ordered.reduce((sum, line) => sum + line.cacheRead, 0),
    totalTokens: ordered.reduce((sum, line) => sum + line.total, 0),
    cost: money(ordered),
    turns: ordered.reduce((sum, line) => sum + line.turns, 0),
    stops,
  };
}

function valueOf(attribute: { readonly value?: Record<string, unknown> }): unknown {
  const value = attribute.value ?? {};
  if ('stringValue' in value) return value['stringValue'];
  if ('intValue' in value) return Number(value['intValue']);
  if ('doubleValue' in value) return value['doubleValue'];
  if ('boolValue' in value) return value['boolValue'];
  if ('arrayValue' in value) return (value['arrayValue'] as { values?: { value?: Record<string, unknown> }[] } | undefined)?.values?.map(valueOf) ?? [];
  return undefined;
}

/** One line of a trace file, as its raw OTLP record fields, without a built `attributes` map or a `TraceSpan`. */
export interface RawTraceLine {
  readonly name: string;
  readonly spanId: string;
  readonly parentSpanId: string | undefined;
  readonly start: number;
  readonly end: number;
  readonly attributes: readonly { readonly key?: string; readonly value?: Record<string, unknown> }[];
}

function numberValueOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function attributeValueOf(attributes: readonly { readonly key?: string; readonly value?: Record<string, unknown> }[], key: string): unknown {
  for (const attribute of attributes) if (attribute.key === key) return valueOf(attribute);
  return undefined;
}

function lineAttributeOf(line: RawTraceLine, key: string): unknown {
  return attributeValueOf(line.attributes, key);
}

function lineNumberOf(line: RawTraceLine, key: string): number {
  return numberValueOf(lineAttributeOf(line, key));
}


function attributesRecordOf(attributes: readonly { readonly key?: string; readonly value?: Record<string, unknown> }[]): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const attribute of attributes) if (typeof attribute.key === 'string') record[attribute.key] = valueOf(attribute);
  return record;
}

/** The largest byte count a `readSync` asks for at once: one reusable buffer, never the whole file. */
const TRACE_CHUNK_BYTES = 1024 * 1024;
const traceChunk = Buffer.allocUnsafe(TRACE_CHUNK_BYTES);

/** The result of one pass over a trace file's complete lines: where the next read resumes, and the tail it left. */
export interface TraceWalk {
  /** The position right after the last complete line: where the next read resumes once the tail is complete. */
  readonly offset: number;
  /** How many complete lines were visited. */
  readonly lines: number;
  /** The position of the end of the file as scanned. */
  readonly end: number;
  /** The bytes after the last newline: an incomplete line the writer has not finished yet. */
  readonly tail: Buffer;
}

/**
 * Reads `file` from `fromOffset` in 1 MiB chunks, visits every complete line in order (empty lines are delivered as no
 * line, matching the whole-file reader's `split`-and-skip), and returns the tail bytes (the incomplete last line of a
 * live append-only file) without visiting them. Multi-byte UTF-8 is carried as bytes across chunk boundaries and
 * decoded only on a whole line. `chunk` is a reusable buffer: one reader, one buffer. `skipLeadingNewline` consumes one
 * newline byte at the start of the scan, the tail that a previous read accepted before its writer completed its line.
 */
export function scanTraceLines(fd: number, stat: { readonly size: number }, fromOffset: number, fromLine: number, visit: (line: number, text: string) => void, chunk: Buffer = traceChunk, skipLeadingNewline = false): TraceWalk {
  const scanCheck = (globalThis as unknown as { __traceScanCheck?: (line: number, text: string) => void }).__traceScanCheck;
  let offset = fromOffset;
  let at = fromLine;
  let skipNewline = skipLeadingNewline;
  let pending: Buffer = Buffer.allocUnsafe(0);
  while (offset < stat.size) {
    const wanted = Math.min(TRACE_CHUNK_BYTES, stat.size - offset);
    let read = 0;
    while (read < wanted) {
      const count = readSync(fd, chunk, read, wanted - read, offset + read);
      if (count === 0) break;
      read += count;
    }
    pending = Buffer.concat([pending, chunk.subarray(0, read)]);
    offset += read;
    if (skipNewline && pending.length > 0 && pending[0] === 0x0a) {
      pending = pending.subarray(1);
      skipNewline = false;
    }
    let newline = pending.indexOf(0x0a);
    while (newline !== -1) {
      at += 1;
      const lineText = pending.subarray(0, newline + 1).toString('utf8').slice(0, -1);
      if (lineText.trim() !== '' && scanCheck !== undefined) scanCheck(at, lineText);
      if (lineText.trim() !== '') visit(at, lineText);
      pending = pending.subarray(newline + 1);
      newline = pending.indexOf(0x0a);
    }
  }
  return { offset: stat.size - pending.byteLength, lines: at, end: offset, tail: pending };
}

/**
 * A live trace's incomplete trailing line: complete records keep no trailing newline. A complete one is accepted
 * (visited) and consumed; an incomplete append stays unread for the next read. Returns whether the tail was accepted.
 * `refuse` throws the file:line error the old whole-file reader threw for a malformed line; a live read skips it.
 */
export function visitTraceTail(file: string, walk: TraceWalk, fromLine: number, visit: (line: number, text: string) => void, refuse: boolean): boolean {
  if (walk.tail.length === 0) return false;
  const text = walk.tail.toString('utf8');
  if (text.trim() === '') return false;
  try {
    JSON.parse(text);
  } catch {
    if (refuse) throw new Error(`${file}:${String(fromLine + 1)}: the trace line is not JSON (src/obs/trace-report.ts)`);
    return false;
  }
  visit(fromLine + 1, text);
  return true;
}

/** One line of a trace as the report reads it. Throws the file:line errors the old whole-file reader threw. */
function parseTraceLine(text: string, file: string, line: number): TraceSpan {
  let held: Record<string, unknown>;
  try {
    held = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`${file}:${String(line)}: the trace line is not JSON (src/obs/trace-report.ts)`);
  }
  const attributes: Record<string, unknown> = {};
  for (const attribute of (held['attributes'] as { key?: string; value?: Record<string, unknown> }[] | undefined) ?? []) {
    if (typeof attribute.key === 'string') attributes[attribute.key] = valueOf(attribute);
  }
  const start = Number(held['startTimeUnixNano']);
  const end = Number(held['endTimeUnixNano']);
  if (typeof held['name'] !== 'string' || !Number.isFinite(start) || !Number.isFinite(end)) throw new Error(`${file}:${String(line)}: the trace line is not an OTLP span (src/obs/trace-report.ts)`);
  return {
    traceId: String(held['traceId'] ?? ''),
    spanId: String(held['spanId'] ?? ''),
    parentSpanId: typeof held['parentSpanId'] === 'string' ? held['parentSpanId'] : undefined,
    name: held['name'],
    start: start / 1_000_000,
    end: end / 1_000_000,
    attributes,
    failed: (held['status'] as { code?: string } | undefined)?.code === 'STATUS_CODE_ERROR',
  };
}

/** One line of a trace file, as its raw record fields, without a built `attributes` map or a `TraceSpan`. */
export function rawTraceLineOf(text: string, file: string, line: number): RawTraceLine {
  let held: Record<string, unknown>;
  try {
    held = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`${file}:${String(line)}: the trace line is not JSON (src/obs/trace-report.ts)`);
  }
  const attributes = (held['attributes'] as { key?: string; value?: Record<string, unknown> }[] | undefined) ?? [];
  const start = Number(held['startTimeUnixNano']);
  const end = Number(held['endTimeUnixNano']);
  if (typeof held['name'] !== 'string' || !Number.isFinite(start) || !Number.isFinite(end)) throw new Error(`${file}:${String(line)}: the trace line is not an OTLP span (src/obs/trace-report.ts)`);
  return {
    name: held['name'],
    spanId: String(held['spanId'] ?? ''),
    parentSpanId: typeof held['parentSpanId'] === 'string' ? held['parentSpanId'] : undefined,
    start: start / 1_000_000,
    end: end / 1_000_000,
    attributes,
  };
}

/** The spans one trace file holds, in the order it wrote them. A line that is not a span is refused by its file and line. */
export function readTraceSpans(file: string): TraceSpan[] {
  const spans: TraceSpan[] = [];
  const fd = openSync(file, 'r');
  try {
    const stat = fstatSync(fd);
    const walk = scanTraceLines(fd, stat, 0, 0, (line, text) => { spans.push(parseTraceLine(text, file, line)); });
    visitTraceTail(file, walk, walk.lines, (line, text) => { spans.push(parseTraceLine(text, file, line)); }, true);
  } finally {
    closeSync(fd);
  }
  return spans;
}

interface Interval { readonly start: number; readonly end: number }

/** The union of intervals, as the stretches it leaves covered. */
function union(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].filter((one) => one.end > one.start).sort((left, right) => left.start - right.start);
  const out: Interval[] = [];
  for (const one of sorted) {
    const last = out[out.length - 1];
    if (last === undefined || one.start > last.end) out.push({ start: one.start, end: one.end });
    else out[out.length - 1] = { start: last.start, end: Math.max(last.end, one.end) };
  }
  return out;
}

function coveredMs(intervals: readonly Interval[]): number {
  return union(intervals).reduce((sum, one) => sum + (one.end - one.start), 0);
}

/** The first ten under the same stable order as a full sort, without retaining a result per span. */
function topSpans(spans: readonly TraceSpan[], compare: (left: TraceSpan, right: TraceSpan) => number): TraceSpan[] {
  const top: TraceSpan[] = [];
  for (const span of spans) {
    let at = top.length;
    while (at > 0 && compare(span, top[at - 1]!) < 0) at -= 1;
    if (at >= 10) continue;
    top.splice(at, 0, span);
    if (top.length > 10) top.pop();
  }
  return top;
}

function rssOf(span: TraceSpan, boundary: 'start' | 'end'): number {
  const value = span.attributes[boundary === 'start' ? 'process.rss.start' : 'process.rss.end'];
  return typeof value === 'number' ? value : 0;
}

interface SpanIndex {
  readonly byId: ReadonlyMap<string, TraceSpan>;
  readonly childMs: ReadonlyMap<string, number>;
}

function indexSpans(spans: readonly TraceSpan[]): SpanIndex {
  const byId = new Map<string, TraceSpan>();
  for (const span of spans) byId.set(span.spanId, span);
  const children = new Map<string, TraceSpan[]>();
  for (const span of spans) {
    if (span.parentSpanId === undefined || !byId.has(span.parentSpanId)) continue;
    const held = children.get(span.parentSpanId) ?? [];
    held.push(span);
    children.set(span.parentSpanId, held);
  }
  const childMs = new Map<string, number>();
  for (const [spanId, spans] of children) childMs.set(spanId, coveredMs(spans));
  return { byId, childMs };
}

export type TraceSummary = Pick<TraceReport, 'spanCount' | 'wallMs' | 'names' | 'agentUsage'>;

/** The live run's projection shares the detailed report's self-time calculation without its diagnostics. */
export function traceSummaryOf(spans: readonly TraceSpan[], index = indexSpans(spans)): TraceSummary {
  const { childMs } = index;
  // The wall clock runs from the earliest span of the run to the last: the trace of one run is one window.
  const from = spans.length === 0 ? 0 : spans.reduce((first, span) => Math.min(first, span.start), Number.POSITIVE_INFINITY);
  const to = spans.length === 0 ? 0 : spans.reduce((last, span) => Math.max(last, span.end), Number.NEGATIVE_INFINITY);
  const wallMs = Math.max(0, to - from);

  const selfBy = new Map<string, { count: number; selfMs: number }>();
  for (const span of spans) {
    const selfMs = Math.max(0, span.end - span.start - (childMs.get(span.spanId) ?? 0));
    const held = selfBy.get(span.name) ?? { count: 0, selfMs: 0 };
    selfBy.set(span.name, { count: held.count + 1, selfMs: held.selfMs + selfMs });
  }
  const names = [...selfBy.entries()]
    .map(([name, held]) => ({ name, count: held.count, selfMs: held.selfMs, percent: wallMs === 0 ? 0 : (held.selfMs / wallMs) * 100 }))
    .sort((left, right) => right.selfMs - left.selfMs || (left.name < right.name ? -1 : 1))
    .slice(0, 20);

  return { spanCount: spans.length, wallMs, names, agentUsage: agentUsageOf(spans) };
}

/** What the spans say: the one function the command and the wiki's page both call. */
export function traceReportOf(spans: readonly TraceSpan[], file: string): TraceReport {
  return traceReportFrom(spans, file, indexSpans(spans));
}

function traceReportFrom(spans: readonly TraceSpan[], file: string, index: SpanIndex): TraceReport {
  const runId = file.split('/').pop()?.replace(/\.jsonl$/u, '') ?? '';
  const { byId } = index;
  const summary = traceSummaryOf(spans, index);
  const { wallMs, names } = summary;
  const from = spans.length === 0 ? 0 : spans.reduce((first, span) => Math.min(first, span.start), Number.POSITIVE_INFINITY);
  const to = spans.length === 0 ? 0 : spans.reduce((last, span) => Math.max(last, span.end), Number.NEGATIVE_INFINITY);

  const memory = topSpans(spans, (left, right) =>
    (rssOf(right, 'end') - rssOf(right, 'start')) - (rssOf(left, 'end') - rssOf(left, 'start')) || rssOf(right, 'end') - rssOf(left, 'end'))
    .map((span) => {
      const start = rssOf(span, 'start');
      const end = rssOf(span, 'end');
      return { name: span.name, spanId: span.spanId, rssStart: start, rssEnd: end, growth: end - start };
    });

  // The run's own span covers everything by construction, so it is the one span that does not count as
  // coverage: it is the interval whose inside must be accounted for. Every other span — a phase, a
  // statement, a child process, a library's own operation — covers the time it was open.
  const roots = spans.filter((span) => span.parentSpanId === undefined || !byId.has(span.parentSpanId));
  const rootStart = roots.reduce((first, span) => Math.min(first, span.start), Number.POSITIVE_INFINITY);
  const rootEnd = roots.reduce((last, span) => Math.max(last, span.end), Number.NEGATIVE_INFINITY);
  const runSpan = roots.find((span) => span.start === rootStart && span.end === rootEnd);
  const covering = runSpan === undefined ? spans : spans.filter((span) => span !== runSpan);
  const covered = union(covering.map((span) => ({ start: span.start, end: span.end })));
  const gaps: UncoveredGap[] = [];
  let uncoveredMs = 0;
  if (spans.length > 0) {
    let at = from;
    for (const one of covered) {
      if (one.end <= from || one.start >= to) continue;
      if (one.start > at) gaps.push({ atMs: at - from, ms: one.start - at });
      at = Math.max(at, one.end);
    }
    if (to > at) gaps.push({ atMs: at - from, ms: to - at });
    uncoveredMs = Math.max(0, wallMs - coveredMs(covered));
  }
  gaps.sort((left, right) => right.ms - left.ms);

  const slowest = topSpans(spans, (left, right) => (right.end - right.start) - (left.end - left.start))
    .map((span) => ({ name: span.name, spanId: span.spanId, ms: span.end - span.start }));

  return {
    file, runId, spanCount: spans.length, wallMs,
    names, memory,
    uncoveredMs, uncoveredPercent: wallMs === 0 ? 0 : (uncoveredMs / wallMs) * 100,
    gaps: gaps.slice(0, 10),
    slowest,
    agentUsage: summary.agentUsage,
  };
}

/** One step of a run, as the spans that name it state it. */
export interface StepReport {
  readonly step: string;
  /** The step's plan span, when the trace holds one. */
  readonly spanId: string;
  /** The step's wall clock: its first span's start to its last span's end. */
  readonly wallMs: number;
  /** The process's resident memory when the step's highest span ended, and when its first began. */
  readonly peakRssBytes: number;
  readonly startRssBytes: number;
  /** The names that took the most time of their own under the step, the slowest first. */
  readonly slowest: readonly { readonly name: string; readonly count: number; readonly selfMs: number }[];
}

/** How many span names a step's report names as its slowest. */
const STEP_NAMES = 5;

/**
 * The steps of one run, in the order their work started. A span belongs to a
 * step when it says so — the plan's `fill.step` span names `madarch.step`, a
 * unit's `fill.unit` span names `madarch.stage` — and everything under such a
 * span belongs to the same step. A step's wall clock runs from its first span
 * to its last, its peak memory is the highest resident memory of anything it
 * ran, and its slowest names are ranked by the time each took of its own. The
 * numbers are the spans' own: nothing here reads a store or a second record.
 */
export function stepReportsOf(spans: readonly TraceSpan[], index: SpanIndex = indexSpans(spans)): StepReport[] {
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

/** How a run id becomes a trace file name: every character a path would read as a separator is one dash. */
function traceFileNameOf(runId: string): string {
  return `${runId.replace(/[^A-Za-z0-9._-]/gu, '-')}.jsonl`;
}

/** The default run summary: span count, wall clock, top names and agent usage, plus the steps of the run. */
export interface TraceRunSummaryValue {
  readonly file: string;
  readonly runId: string;
  readonly report: TraceSummary;
  readonly steps: readonly StepReport[];
  readonly startedAtMs: number;
  readonly endedAtMs: number;
}

/** A span kept in the summary fold: parents, step carriers and roots only; leaves fold into their parent's aggregates. */
interface TraceSummaryNode {
  readonly nameIndex: number;
  readonly parentSpanId: string | undefined;
  readonly ownStepIndex: number | undefined;
  fillStep: boolean;
  start: number;
  end: number;
  rssStart: number;
  rssEnd: number;
  rssPeak: number;
}

interface TraceSummaryBounds {
  minStart: number;
  maxEnd: number;
  maxPeak: number;
  anyPeak: boolean;
  maxEndRss: number;
  firstStartRss: number;
}

interface TraceStepAggregate {
  readonly step: string;
  planSpanId: string | undefined;
  readonly nameStats: Map<number, { count: number; selfMs: number }>;
  readonly bounds: TraceSummaryBounds;
}

/** The exact report fields the live run page consumes; the detailed CLI diagnostics are not collected. */
export function summarizeTraceFile(file: string): TraceRunSummaryValue {
  const fd = openSync(file, 'r');
  try {
    const stat = fstatSync(fd);
    return withSpanSync('trace.read', {}, () => summarizeTraceFileFrom(fd, stat, file));
  } finally {
    closeSync(fd);
  }
}

function summarizeTraceFileFrom(fd: number, stat: { readonly size: number }, file: string, chunk: Buffer = traceChunk): TraceRunSummaryValue {
  const parentIds = new Set<string>();
  const seenIds = new Set<string>();
  let spanCount = 0;
  let from = Number.POSITIVE_INFINITY;
  let to = Number.NEGATIVE_INFINITY;
  const agentUsageLines: { readonly name: string; readonly spanId: string | undefined; readonly attributes: Record<string, unknown> }[] = [];
  const pass1 = (line: number, text: string) => {
    const held = rawTraceLineOf(text, file, line);
    spanCount += 1;
    seenIds.add(held.spanId);
    if (held.start < from) from = held.start;
    if (held.end > to) to = held.end;
    if (held.name === 'agent.usage') agentUsageLines.push({ name: held.name, spanId: held.spanId, attributes: attributesRecordOf(held.attributes) });
    if (held.parentSpanId !== undefined) parentIds.add(held.parentSpanId);
  };
  {
    const walk = scanTraceLines(fd, stat, 0, 0, pass1, chunk);
    visitTraceTail(file, walk, walk.lines, pass1, false);
  }
  const wallMs = from === Number.POSITIVE_INFINITY ? 0 : Math.max(0, to - from);
  const startedAtMs = from === Number.POSITIVE_INFINITY ? 0 : from;
  const endedAtMs = to === Number.NEGATIVE_INFINITY ? 0 : to;

  const nameIndex = new Map<string, number>();
  const namesList: string[] = [];
  const stepIndex = new Map<string, number>();
  const stepsList: string[] = [];
  const internName = (name: string): number => {
    let at = nameIndex.get(name);
    if (at === undefined) { at = namesList.length; nameIndex.set(name, at); namesList.push(name); }
    return at;
  };
  const internStep = (name: string): number => {
    let at = stepIndex.get(name);
    if (at === undefined) { at = stepsList.length; stepIndex.set(name, at); stepsList.push(name); }
    return at;
  };
  const ownStepOf = (attributes: readonly { readonly key?: string; readonly value?: Record<string, unknown> }[]): string | undefined => {
    const named = attributeValueOf(attributes, 'madarch.step') ?? attributeValueOf(attributes, 'madarch.stage');
    return typeof named === 'string' && named !== '' ? named : undefined;
  };
  const ownStepIndexOf = (attributes: readonly { readonly key?: string; readonly value?: Record<string, unknown> }[]): number | undefined => {
    const held = ownStepOf(attributes);
    return held === undefined ? undefined : internStep(held);
  };

  const foldBounds = (id: string, start: number, end: number, rssPeak: number, rssStart: number, rssEnd: number): void => {
    let bounds = boundsById.get(id);
    if (bounds === undefined) {
      bounds = { minStart: start, maxEnd: end, maxPeak: rssPeak > 0 ? rssPeak : 0, anyPeak: rssPeak > 0, maxEndRss: rssEnd, firstStartRss: rssStart };
      boundsById.set(id, bounds);
      return;
    }
    if (start < bounds.minStart) { bounds.minStart = start; bounds.firstStartRss = rssStart; }
    if (end > bounds.maxEnd) bounds.maxEnd = end;
    bounds.anyPeak = bounds.anyPeak || rssPeak > 0;
    if (rssPeak > 0) bounds.maxPeak = Math.max(bounds.maxPeak, rssPeak);
    else bounds.maxEndRss = Math.max(bounds.maxEndRss, rssEnd);
  };
  const foldInterval = (id: string, start: number, end: number): void => {
    const held = childIntervals.get(id) ?? [];
    held.push({ start, end });
    childIntervals.set(id, held);
  };

  const nodes = new Map<string, TraceSummaryNode>();
  const childIntervals = new Map<string, Interval[]>();
  const leafStatsByParent = new Map<string, Map<number, { count: number; selfMs: number }>>();
  const boundsById = new Map<string, TraceSummaryBounds>();
  const nameStats = new Map<number, { count: number; selfMs: number }>();
  const foldLeafStats = (parentSpanId: string, nameIndexValue: number, count: number, selfMs: number): void => {
    const held = leafStatsByParent.get(parentSpanId) ?? new Map<number, { count: number; selfMs: number }>();
    const stat = held.get(nameIndexValue) ?? { count: 0, selfMs: 0 };
    stat.count += count;
    stat.selfMs += selfMs;
    held.set(nameIndexValue, stat);
    leafStatsByParent.set(parentSpanId, held);
  };
  const foldNameStats = (nameIndexValue: number, count: number, selfMs: number): void => {
    const held = nameStats.get(nameIndexValue) ?? { count: 0, selfMs: 0 };
    held.count += count;
    held.selfMs += selfMs;
    nameStats.set(nameIndexValue, held);
  };

  const pass2 = (line: number, text: string) => {
    const held = rawTraceLineOf(text, file, line);
    const nameIndexValue = internName(held.name);
    const ownStepIndex = ownStepIndexOf(held.attributes);
    const parentSpanId = held.parentSpanId;
    const leaf = parentSpanId !== undefined && seenIds.has(parentSpanId) && !parentIds.has(held.spanId) && ownStepIndex === undefined;
    const rssPeak = lineNumberOf(held, 'process.rss.peak');
    const rssStart = lineNumberOf(held, 'process.rss.start');
    const rssEnd = lineNumberOf(held, 'process.rss.end');
    if (leaf) {
      const selfMs = Math.max(0, held.end - held.start);
      foldInterval(parentSpanId, held.start, held.end);
      foldLeafStats(parentSpanId, nameIndexValue, 1, selfMs);
      foldBounds(parentSpanId, held.start, held.end, rssPeak, rssStart, rssEnd);
      foldNameStats(nameIndexValue, 1, selfMs);
    } else {
      let node = nodes.get(held.spanId);
      if (node === undefined) {
        node = { nameIndex: nameIndexValue, parentSpanId, ownStepIndex, fillStep: held.name === 'fill.step', start: held.start, end: held.end, rssStart, rssEnd, rssPeak };
        nodes.set(held.spanId, node);
      } else {
        node.start = held.start;
        node.end = held.end;
        node.rssStart = rssStart;
        node.rssEnd = rssEnd;
        node.rssPeak = rssPeak;
        node.fillStep = held.name === 'fill.step';
      }
      foldBounds(held.spanId, held.start, held.end, rssPeak, rssStart, rssEnd);
      if (parentSpanId !== undefined && seenIds.has(parentSpanId)) foldInterval(parentSpanId, held.start, held.end);
    }
  };
  {
    const walk = scanTraceLines(fd, stat, 0, 0, pass2, chunk);
    visitTraceTail(file, walk, walk.lines, pass2, false);
  }

  const stepOfSpan = new Map<string, string | undefined>();
  const stepFor = (spanId: string): string | undefined => {
    const held = stepOfSpan.get(spanId);
    if (held !== undefined || stepOfSpan.has(spanId)) return held;
    const node = nodes.get(spanId);
    if (node === undefined) { stepOfSpan.set(spanId, undefined); return undefined; }
    if (node.ownStepIndex !== undefined) { const step = stepsList[node.ownStepIndex]!; stepOfSpan.set(spanId, step); return step; }
    const parent = node.parentSpanId === undefined ? undefined : stepFor(node.parentSpanId);
    stepOfSpan.set(spanId, parent);
    return parent;
  };

  const stepAggregates = new Map<string, TraceStepAggregate>();
  for (const [spanId, node] of nodes) {
    const nodeChildMs = coveredMs(childIntervals.get(spanId) ?? []);
    const nodeSelfMs = Math.max(0, node.end - node.start - nodeChildMs);
    foldNameStats(node.nameIndex, 1, nodeSelfMs);
    const step = stepFor(spanId);
    if (step === undefined) continue;
    let aggregate = stepAggregates.get(step);
    if (aggregate === undefined) {
      aggregate = { step, planSpanId: undefined, nameStats: new Map<number, { count: number; selfMs: number }>(), bounds: { minStart: Number.POSITIVE_INFINITY, maxEnd: Number.NEGATIVE_INFINITY, maxPeak: 0, anyPeak: false, maxEndRss: 0, firstStartRss: 0 } };
      stepAggregates.set(step, aggregate);
    }
    if (node.fillStep && aggregate.planSpanId === undefined) aggregate.planSpanId = spanId;
    const foldName = (index: number, count: number, selfMs: number): void => {
      const held = aggregate.nameStats.get(index) ?? { count: 0, selfMs: 0 };
      held.count += count;
      held.selfMs += selfMs;
      aggregate.nameStats.set(index, held);
    };
    foldName(node.nameIndex, 1, nodeSelfMs);
    const leafStats = leafStatsByParent.get(spanId);
    if (leafStats !== undefined) for (const [index, held] of leafStats) foldName(index, held.count, held.selfMs);
    const bounds = boundsById.get(spanId);
    if (bounds !== undefined) {
      const aggregateBounds = aggregate.bounds;
      if (bounds.minStart < aggregateBounds.minStart) { aggregateBounds.minStart = bounds.minStart; aggregateBounds.firstStartRss = bounds.firstStartRss; }
      if (bounds.maxEnd > aggregateBounds.maxEnd) aggregateBounds.maxEnd = bounds.maxEnd;
      aggregateBounds.anyPeak = aggregateBounds.anyPeak || bounds.anyPeak;
      if (bounds.anyPeak) aggregateBounds.maxPeak = Math.max(aggregateBounds.maxPeak, bounds.maxPeak);
      else aggregateBounds.maxEndRss = Math.max(aggregateBounds.maxEndRss, bounds.maxEndRss);
    }
  }

  const nameShares = [...nameStats.entries()]
    .map(([index, held]) => ({ name: namesList[index]!, count: held.count, selfMs: held.selfMs, percent: wallMs === 0 ? 0 : (held.selfMs / wallMs) * 100 }))
    .sort((left, right) => right.selfMs - left.selfMs || (left.name < right.name ? -1 : 1))
    .slice(0, 20);

  const stepReports: StepReport[] = [];
  for (const aggregate of stepAggregates.values()) {
    const { bounds } = aggregate;
    const wallMsStep = Math.max(0, bounds.maxEnd - bounds.minStart);
    const slowest = [...aggregate.nameStats.entries()]
      .map(([index, held]) => ({ name: namesList[index]!, count: held.count, selfMs: held.selfMs }))
      .sort((left, right) => right.selfMs - left.selfMs || (left.name < right.name ? -1 : 1))
      .slice(0, STEP_NAMES);
    stepReports.push({
      step: aggregate.step,
      spanId: aggregate.planSpanId ?? '',
      wallMs: wallMsStep,
      peakRssBytes: Math.max(bounds.firstStartRss, bounds.anyPeak ? bounds.maxPeak : bounds.maxEndRss),
      startRssBytes: bounds.firstStartRss,
      slowest,
    });
  }
  const startOf = new Map(stepReports.map((report) => [report.step, (stepAggregates.get(report.step)?.bounds.minStart) ?? Number.POSITIVE_INFINITY]));
  stepReports.sort((left, right) => (startOf.get(left.step) ?? 0) - (startOf.get(right.step) ?? 0) || (left.step < right.step ? -1 : left.step > right.step ? 1 : 0));

  return {
    file,
    runId: file.split('/').pop()?.replace(/\.jsonl$/u, '') ?? '',
    report: { spanCount, wallMs, names: nameShares, agentUsage: agentUsageOf(agentUsageLines) },
    steps: stepReports,
    startedAtMs,
    endedAtMs,
  };
}

/** A live trace is append-only. Keep its parsed prefix, not another record of the run's counters. */
export class TraceSpanReader {
  private held: { file: string; dev: number; ino: number; size: number; mtime: number; offset: number; lines: number; spans: TraceSpan[]; tailAccepted: boolean } | undefined;
  private summaryHeld: { file: string; dev: number; ino: number; size: number; mtime: number; ctime: number; value: TraceRunSummaryValue } | undefined;
  private readonly chunk = Buffer.allocUnsafe(TRACE_CHUNK_BYTES);

  /** The spans of a trace file, folded chunk by chunk: the legacy path now reads the same way the summary does. */
  read(file: string): TraceSpan[] {
    const fd = openSync(file, 'r');
    try {
      const stat = fstatSync(fd);
      const previous = this.held;
      const held = previous !== undefined && previous.file === file && previous.dev === stat.dev && previous.ino === stat.ino
        && stat.size >= previous.size && (stat.size !== previous.size || stat.mtimeMs === previous.mtime)
        ? previous : { file, dev: stat.dev, ino: stat.ino, size: 0, mtime: 0, offset: 0, lines: 0, spans: [], tailAccepted: false };
      const walk = scanTraceLines(fd, stat, held.offset, held.lines, (line, text) => { held.spans.push(parseTraceLine(text, file, line)); }, this.chunk, held.tailAccepted);
      held.tailAccepted = false;
      if (visitTraceTail(file, walk, walk.lines, (line, text) => { held.spans.push(parseTraceLine(text, file, line)); }, false)) {
        held.lines = walk.lines + 1;
        held.offset = walk.end;
        held.tailAccepted = true;
      } else {
        held.lines = walk.lines;
        held.offset = walk.offset;
      }
      held.size = stat.size;
      held.mtime = stat.mtimeMs;
      this.held = held;
      return held.spans;
    } finally {
      closeSync(fd);
    }
  }

  /** The run's summary read from the file in two passes, with only the compact answer cached per file. */
  readTraceRunSummary(file: string): TraceRunSummaryValue {
    const fd = openSync(file, 'r');
    try {
      const stat = fstatSync(fd);
      const held = this.summaryHeld;
      if (held !== undefined && held.file === file && held.dev === stat.dev && held.ino === stat.ino
        && held.size === stat.size && held.mtime === stat.mtimeMs && held.ctime === stat.ctimeMs) return held.value;
      const value = summarizeTraceFileFrom(fd, stat, file, this.chunk);
      this.summaryHeld = { file, dev: stat.dev, ino: stat.ino, size: stat.size, mtime: stat.mtimeMs, ctime: stat.ctimeMs, value };
      return value;
    } finally {
      closeSync(fd);
    }
  }
}

/** One request over a threshold, as `madarch trace --slow` lists it, with the work its trace names it took. */
export interface SlowRequest {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly ms: number;
  readonly stages: readonly { readonly name: string; readonly ms: number }[];
}

/**
 * Every request of one run that took longer than the threshold, latest first, with its child spans: the stage that took
 * the time a hung request's reader looks for (`madarch trace --slow`).
 */
export function readSlowRequests(options: { readonly store: string; readonly runId?: string; readonly overMs?: number }): SlowRequest[] {
  const files = traceFiles(options.store);
  const runId = options.runId;
  const chosen = runId === undefined ? files[0] : files.find((one) => one.runId === runId || one.file.endsWith(`/${traceFileNameOf(runId)}`));
  if (chosen === undefined) return [];
  const spans = readTraceSpans(chosen.file);
  const overMs = options.overMs ?? 1_000;
  const requests = spans.filter((span) => span.name === 'http.request' && span.end - span.start >= overMs).sort((left, right) => (right.end - right.start) - (left.end - left.start));
  return requests.map((request) => {
    const children = spans.filter((span) => span.parentSpanId === request.spanId);
    const stages: { name: string; ms: number }[] = [];
    const walk = (parent: string): void => {
      for (const span of spans.filter((one) => one.parentSpanId === parent)) {
        stages.push({ name: span.name, ms: Math.round((span.end - span.start) * 10) / 10 });
        walk(span.spanId);
      }
    };
    walk(request.spanId);
    void children;
    return {
      method: String(request.attributes['http.request.method'] ?? request.attributes['http.method'] ?? ''),
      path: String(request.attributes['url.path'] ?? request.attributes['http.path'] ?? ''),
      status: Number(request.attributes['http.response.status_code'] ?? request.attributes['http.status'] ?? 0),
      ms: Math.round((request.end - request.start) * 10) / 10,
      stages,
    };
  });
}

/** The exact report fields the live run page consumes; the detailed CLI diagnostics are not collected. */
export function readTraceRunSummary(options: { readonly store: string; readonly runId?: string }, reader?: TraceSpanReader): TraceRunSummaryValue {
  const files = traceFiles(options.store);
  if (files.length === 0) raise(`the store holds no trace: its traces are one JSON lines file per run in ${join(options.store, 'traces')}, and a fill writes one`);
  const chosen = options.runId === undefined ? files[0]! : files.find((one) => one.runId === options.runId || one.file.endsWith(`/${traceFileNameOf(options.runId!)}`));
  if (chosen === undefined) raise(`the store holds no trace of run ${JSON.stringify(options.runId)}; its runs are ${files.map((one) => JSON.stringify(one.runId)).join(', ')}`);
  return reader === undefined ? summarizeTraceFile(chosen.file) : reader.readTraceRunSummary(chosen.file);
}

/** The report of one store's trace: `--run` names it, and the newest one is read when it does not. */
export function readTraceReport(options: { readonly store: string; readonly runId?: string }): TraceReport {
  const files = traceFiles(options.store);
  if (files.length === 0) throw new Error(`${join(options.store, 'traces')}:1: the store holds no trace; its traces are one JSON lines file per run there, and one is written by a fill (src/obs/trace-report.ts)`);
  const chosen = options.runId === undefined ? files[0]! : files.find((one) => one.runId === options.runId || one.file.endsWith(`/${traceFileNameOf(options.runId!)}`));
  if (chosen === undefined) throw new Error(`${join(options.store, 'traces')}:1: the store holds no trace of run ${JSON.stringify(options.runId)}; its runs are ${files.map((one) => JSON.stringify(one.runId)).join(', ')} (src/obs/trace-report.ts)`);
  return traceReportOf(readTraceSpans(chosen.file), chosen.file);
}

function ms(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${value.toFixed(1)} ms`;
}

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The report in plain words, as `madarch trace` prints it. */
export function renderTraceReport(report: TraceReport): string {
  const lines: string[] = [];
  lines.push(`Trace: ${report.file}`);
  lines.push(`Run ${report.runId}: ${ms(report.wallMs)} wall clock over ${String(report.spanCount)} spans`);
  lines.push('');
  lines.push('The names that took the most time of their own (self time; children counted under their own names):');
  for (const name of report.names) lines.push(`  ${ms(name.selfMs).padStart(11)}  ${name.percent.toFixed(1).padStart(5)}%  ${String(name.count).padStart(6)}x  ${name.name}`);
  lines.push('');
  lines.push('The spans that made the process grow the most (resident memory, start to end):');
  for (const held of report.memory) lines.push(`  ${`${held.growth >= 0 ? '+' : ''}${mb(held.growth)}`.padStart(12)}  ${mb(held.rssStart)} → ${mb(held.rssEnd)}  ${held.name}`);
  lines.push('');
  lines.push(`Time no span covers: ${ms(report.uncoveredMs)} (${report.uncoveredPercent.toFixed(1)}% of the wall clock)`);
  for (const gap of report.gaps) lines.push(`  ${ms(gap.ms).padStart(11)} at ${ms(gap.atMs)} into the run`);
  lines.push('');
  lines.push('The slowest single spans:');
  for (const held of report.slowest) lines.push(`  ${ms(held.ms).padStart(11)}  ${held.name}  (${held.spanId})`);
  if (report.agentUsage.lines.length > 0) {
    const usage = report.agentUsage;
    lines.push('');
    lines.push(`Agent usage: ${String(usage.turns)} prompt turns, ${String(usage.inputTokens)} tokens in, ${String(usage.outputTokens)} out, ${String(usage.cachedWriteTokens)} written to cache, ${String(usage.cachedReadTokens)} read from cache, ${String(usage.totalTokens)} total${usage.cost.length === 0 ? '' : `, cost ${usage.cost.map((one) => `${String(one.amount)} ${one.currency}`).join(', ')}`}`);
    for (const line of usage.lines) {
      const where = `${line.plugin} ${line.kind}${line.field === '' ? '' : `/${line.field}`}${line.model === '' ? '' : ` on ${line.model}`}`;
      lines.push(`  ${String(line.inputTokens).padStart(9)} in  ${String(line.outputTokens).padStart(9)} out  ${String(line.cachedWriteTokens).padStart(9)} cache-write  ${String(line.cachedReadTokens).padStart(12)} cache-read  ${String(line.totalTokens).padStart(9)} total${line.cost.length === 0 ? '' : `  ${line.cost.map((one) => `${String(one.amount)} ${one.currency}`).join(', ')}`}  ${where}${line.stopped === null ? '' : `  [stopped: ${line.stopped.bound}, ${line.stopped.scope} bound]`}`);
    }
    for (const stop of usage.stops) lines.push(`  stopped: the ${stop.scope} ${stop.bound} bound ended the ${stop.kind}${stop.field === '' ? '' : `/${stop.field}`} turn${stop.model === '' ? '' : ` of ${stop.model}`}`);
  }
  return `${lines.join('\n')}\n`;
}
