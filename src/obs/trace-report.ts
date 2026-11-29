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
 * The run page reads a trace while the fill appends to it. The first poll folds
 * one snapshot in 1 MiB chunks; the next polls fold only the appended bytes.
 * The reader keeps the index of the active generation, not its decoded spans.
 */
import { closeSync, fstatSync, openSync, readSync, statSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { raise } from '../model/raise.js';
import { ChildIntervals, TraceIds, TraceSlots } from './trace-summary-index.js';
import { traceFileOf, traceFiles, withSpanSync } from './trace.js';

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

interface UsageSpan {
  readonly name: string;
  readonly spanId?: string;
  readonly attributes: Readonly<Record<string, unknown>>;
}

interface UsageTokens {
  inputTokens: number;
  outputTokens: number;
  cachedWriteTokens: number;
  cachedReadTokens: number;
  totalTokens: number;
}

function usageTokens(): UsageTokens {
  return { inputTokens: 0, outputTokens: 0, cachedWriteTokens: 0, cachedReadTokens: 0, totalTokens: 0 };
}

function changeUsageTokens(held: UsageTokens, change: UsageTokens, sign: 1 | -1 = 1): void {
  held.inputTokens += sign * change.inputTokens;
  held.outputTokens += sign * change.outputTokens;
  held.cachedWriteTokens += sign * change.cachedWriteTokens;
  held.cachedReadTokens += sign * change.cachedReadTokens;
  held.totalTokens += sign * change.totalTokens;
}

interface UsageEstimate {
  readonly tokens: UsageTokens;
  readonly cost: Map<string, number>;
}

interface UsageLineState {
  readonly kind: string;
  readonly field: string;
  readonly model: string;
  readonly plugin: string;
  readonly tokens: UsageTokens;
  readonly cost: Map<string, { amount: number; contributors: number }>;
  turns: number;
  stopped: AgentUsageLine['stopped'];
}

function roundedUsageCost(cost: Iterable<readonly [string, number]>): { currency: string; amount: number }[] {
  return Array.from(cost, ([currency, amount]) => ({ currency, amount: Number(amount.toFixed(6)) }))
    .sort((left, right) => left.currency < right.currency ? -1 : left.currency > right.currency ? 1 : 0);
}

/**
 * Each `agent.usage` span carries one turn's increment, never a cumulative total. An answer replaces the provisional
 * charges for its turn, never adds to them. A turn still open spends according to its estimates but counts no turn yet.
 * Only open turns need their charges retained; answered turns keep only their key to reconcile late records.
 */
class AgentUsageFold {
  private readonly lines = new Map<string, UsageLineState>();
  private readonly turns = new Map<string, UsageEstimate | 'answered'>();
  private readonly stops: AgentUsageReport['stops'][number][] = [];
  private value: AgentUsageReport | undefined;

  add(span: UsageSpan): void {
    if (span.name !== 'agent.usage') return;
    const attributes = span.attributes;
    const kind = typeof attributes['agent.kind'] === 'string' ? attributes['agent.kind'] : '';
    const field = typeof attributes['agent.field'] === 'string' ? attributes['agent.field'] : '';
    const model = typeof attributes['agent.model'] === 'string' ? attributes['agent.model'] : '';
    const key = `${kind}\u0000${field}\u0000${model}`;
    const named = typeof attributes['agent.turn'] === 'string' ? attributes['agent.turn'] : span.spanId;
    const turnKey = `${key}\u0000${named}`;
    const provisional = attributes['agent.estimate'] === true;
    const turn = this.turns.get(turnKey);
    if (provisional && turn === 'answered') return;

    let held = this.lines.get(key);
    if (held === undefined) {
      const plugin = typeof attributes['agent.plugin'] === 'string' ? attributes['agent.plugin'] : '';
      held = { kind, field, model, plugin, tokens: usageTokens(), cost: new Map(), turns: 0, stopped: null };
      this.lines.set(key, held);
    }
    this.value = undefined;

    let estimate: UsageEstimate | undefined;
    if (turn !== 'answered') {
      if (provisional) {
        estimate = turn;
        if (estimate === undefined) {
          estimate = { tokens: usageTokens(), cost: new Map() };
          this.turns.set(turnKey, estimate);
        }
      } else {
        this.turns.set(turnKey, 'answered');
        held.turns += 1;
        if (turn !== undefined) {
          changeUsageTokens(held.tokens, turn.tokens, -1);
          for (const [currency, amount] of turn.cost) {
            const tally = held.cost.get(currency)!;
            tally.contributors -= 1;
            if (tally.contributors === 0) held.cost.delete(currency);
            else tally.amount -= amount;
          }
        }
      }
    }

    const inputTokens = spanNumber(attributes, 'agent.tokens.input');
    const outputTokens = spanNumber(attributes, 'agent.tokens.output');
    const tokens = {
      inputTokens, outputTokens,
      cachedWriteTokens: spanNumber(attributes, 'agent.tokens.cache_write'),
      cachedReadTokens: spanNumber(attributes, 'agent.tokens.cache_read'),
      totalTokens: Math.max(spanNumber(attributes, 'agent.tokens.total'), inputTokens + outputTokens),
    };
    changeUsageTokens(held.tokens, tokens);
    if (estimate !== undefined) changeUsageTokens(estimate.tokens, tokens);
    for (const [name, value] of Object.entries(attributes)) {
      if (!name.startsWith('agent.cost.') || typeof value !== 'number') continue;
      const currency = name.slice('agent.cost.'.length);
      let tally = held.cost.get(currency);
      if (tally === undefined) {
        tally = { amount: 0, contributors: 0 };
        held.cost.set(currency, tally);
      }
      const previous = estimate?.cost.get(currency);
      if (previous === undefined) tally.contributors += 1;
      tally.amount += value;
      estimate?.cost.set(currency, (previous ?? 0) + value);
    }
    const bound = attributes['agent.bound.stop'];
    const scope = attributes['agent.bound.scope'];
    if ((bound === 'tokens' || bound === 'cost') && (scope === 'plugin' || scope === 'run')) {
      held.stopped = { bound, scope };
      this.stops.push({ kind, field, model, bound, scope });
    }
  }

  snapshot(): AgentUsageReport {
    if (this.value !== undefined) return this.value;
    const ordered = [...this.lines.values()].sort((left, right) => (left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0)
      || (left.field < right.field ? -1 : left.field > right.field ? 1 : 0)
      || (left.model < right.model ? -1 : left.model > right.model ? 1 : 0));
    const total = usageTokens();
    const cost = new Map<string, number>();
    let turns = 0;
    const lines = ordered.map((line) => {
      changeUsageTokens(total, line.tokens);
      turns += line.turns;
      const amounts: [string, number][] = [];
      for (const [currency, { amount }] of line.cost) {
        cost.set(currency, (cost.get(currency) ?? 0) + amount);
        amounts.push([currency, amount]);
      }
      return {
        kind: line.kind, field: line.field, model: line.model, plugin: line.plugin, ...line.tokens,
        cost: roundedUsageCost(amounts), turns: line.turns, stopped: line.stopped,
      };
    });
    this.value = { lines, ...total, cost: roundedUsageCost(cost), turns, stops: this.stops.slice() };
    return this.value;
  }
}

/** What the run's model calls cost, from the trace alone. */
export function agentUsageOf(spans: readonly UsageSpan[]): AgentUsageReport {
  const fold = new AgentUsageFold();
  for (const span of spans) fold.add(span);
  return fold.snapshot();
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
  readonly traceId: string;
  readonly failed: boolean;
  readonly name: string;
  readonly spanId: string;
  readonly parentSpanId: string | undefined;
  readonly start: number;
  readonly end: number;
  readonly attributes: readonly { readonly key?: string; readonly value?: Record<string, unknown> }[];
}

function attributesRecordOf(attributes: readonly { readonly key?: string; readonly value?: Record<string, unknown> }[]): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const attribute of attributes) if (typeof attribute.key === 'string') record[attribute.key] = valueOf(attribute);
  return record;
}

/** The largest byte count a read asks for at once. */
const TRACE_CHUNK_BYTES = 1024 * 1024;
const traceChunk = Buffer.allocUnsafe(TRACE_CHUNK_BYTES);
type ReadTraceChunk = (fd: number, chunk: Buffer, offset: number, length: number, position: number) => number;
interface TraceCursor { readonly offset: number; readonly lines: number; readonly tailAccepted: boolean }
const START: TraceCursor = { offset: 0, lines: 0, tailAccepted: false };
type VisitTraceLine = (raw: RawTraceLine, line: number) => void;

function traceError(file: string, line: number, message: string, cause?: unknown): Error {
  return new Error(`${file}:${String(line)}: ${message} (src/obs/trace-report.ts)`, cause === undefined ? undefined : { cause });
}

function decodeTraceLine(text: string, file: string, line: number, allowIncomplete: boolean): RawTraceLine | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (allowIncomplete) return undefined;
    throw traceError(file, line, 'the trace line is not JSON');
  }
  if (parsed === null || typeof parsed !== 'object') throw traceError(file, line, 'the trace line is not an OTLP span');
  const held = parsed as Record<string, unknown>;
  const start = Number(held['startTimeUnixNano']);
  const end = Number(held['endTimeUnixNano']);
  const attributes = held['attributes'] ?? [];
  if (typeof held['name'] !== 'string' || !Number.isFinite(start) || !Number.isFinite(end) || !Array.isArray(attributes)) {
    throw traceError(file, line, 'the trace line is not an OTLP span');
  }
  return {
    traceId: String(held['traceId'] ?? ''),
    name: held['name'],
    spanId: String(held['spanId'] ?? ''),
    parentSpanId: typeof held['parentSpanId'] === 'string' ? held['parentSpanId'] : undefined,
    start: start / 1_000_000,
    end: end / 1_000_000,
    attributes,
    failed: (held['status'] as { code?: string } | undefined)?.code === 'STATUS_CODE_ERROR',
  };
}

/** One byte scanner; strict and live reads differ only in what they accept at EOF. */
function* traceScan(file: string, fd: number, size: number, cursor: TraceCursor, visit: VisitTraceLine, live: boolean, chunk: Buffer, readChunk: ReadTraceChunk): Generator<void, TraceCursor> {
  let { offset, lines, tailAccepted } = cursor;
  let completeOffset = offset;
  const fragments: Buffer[] = [];
  const deliver = (raw: RawTraceLine, line: number): void => {
    try { visit(raw, line); } catch (error) {
      throw traceError(file, line, error instanceof Error ? error.message : String(error), error);
    }
  };
  const textOf = (last: Buffer): string => {
    if (fragments.length === 0) return last.toString('utf8');
    fragments.push(last);
    const text = Buffer.concat(fragments).toString('utf8');
    fragments.length = 0;
    return text;
  };
  while (offset < size) {
    const wanted = Math.min(chunk.length, size - offset);
    const count = readChunk(fd, chunk, 0, wanted, offset);
    if (count === 0) throw traceError(file, tailAccepted ? lines : lines + 1, `short trace read at byte ${String(offset)} before snapshot end ${String(size)}`);
    let at = 0;
    if (tailAccepted) {
      // The accepted JSON and its later line terminator are one physical line.
      for (; at < count; at += 1) {
        const byte = chunk[at];
        if (byte === 0x0a) { at += 1; tailAccepted = false; break; }
        if (byte !== 0x20 && byte !== 0x0d && byte !== 0x09) throw traceError(file, lines, 'non-whitespace follows the accepted trace line');
      }
      completeOffset = offset + at;
    }
    while (at < count) {
      const newline = chunk.indexOf(0x0a, at);
      if (newline === -1 || newline >= count) {
        fragments.push(Buffer.from(chunk.subarray(at, count)));
        break;
      }
      const text = textOf(chunk.subarray(at, newline));
      lines += 1;
      if (text.trim() !== '') {
        const raw = decodeTraceLine(text, file, lines, false)!;
        deliver(raw, lines);
      }
      at = newline + 1;
      completeOffset = offset + at;
    }
    offset += count;
    if (offset < size) yield;
  }
  if (fragments.length > 0) {
    const text = Buffer.concat(fragments).toString('utf8');
    if (text.trim() !== '') {
      const raw = decodeTraceLine(text, file, lines + 1, live);
      if (raw !== undefined) {
        deliver(raw, ++lines);
        return { offset, lines, tailAccepted: true };
      }
    }
  }
  return { offset: completeOffset, lines, tailAccepted };
}

/** Read one bounded file snapshot, using the same decoder as the incremental reader. */
export function readTraceFile(file: string, visit: VisitTraceLine, live = false, readChunk: ReadTraceChunk = readSync): void {
  const fd = openSync(file, 'r');
  try {
    const scan = traceScan(file, fd, fstatSync(fd).size, START, visit, live, traceChunk, readChunk);
    while (!scan.next().done) { /* A synchronous caller runs the same scan without yielding. */ }
  } finally { closeSync(fd); }
}

function traceSpanOf(raw: RawTraceLine): TraceSpan {
  return { ...raw, attributes: attributesRecordOf(raw.attributes) };
}

/** The spans one trace file holds, in the order it wrote them. A line that is not a span is refused by its file and line. */
export function readTraceSpans(file: string): TraceSpan[] {
  const spans: TraceSpan[] = [];
  readTraceFile(file, (raw) => { spans.push(traceSpanOf(raw)); });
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

interface NameTotal { count: number; selfMs: number }

function addName(totals: Map<number, NameTotal>, name: number, count: number, selfMs: number): void {
  const held = totals.get(name);
  if (held === undefined) totals.set(name, { count, selfMs });
  else { held.count += count; held.selfMs += selfMs; }
}

class StepFold {
  readonly names = new Map<number, NameTotal>();
  start = Infinity;
  first = Infinity;
  end = -Infinity;
  startRss = 0;
  peak = 0;
  endRss = -Infinity;
  planLine = Infinity;
  planId = '';

  include(start: number, end: number, line: number, startRss: number, peak: number, endRss: number): void {
    if (start < this.start || (start === this.start && line < this.first)) {
      this.start = start;
      this.first = line;
      this.startRss = startRss;
    }
    this.end = Math.max(this.end, end);
    this.peak = Math.max(this.peak, peak);
    this.endRss = Math.max(this.endRss, endRss);
  }

  plan(line: number, spanId: string): void {
    if (line >= this.planLine) return;
    this.planLine = line;
    this.planId = spanId;
  }

  merge(other: StepFold): void {
    for (const [name, { count, selfMs }] of other.names) addName(this.names, name, count, selfMs);
    this.include(other.start, other.end, other.first, other.startRss, other.peak, other.endRss);
    this.plan(other.planLine, other.planId);
  }
}

// Inheritance destinations: positive slot = not resolved yet, -1 = no step,
// -2 and below = resolved step. A slot is its own unresolved root until linked.
const NO_STEP = -1;

class TraceSummaryFold {
  private readonly slots = new TraceSlots();
  private readonly ids = new TraceIds(this.slots);
  private readonly children = new ChildIntervals();
  private readonly groups = new Map<number, StepFold>();
  private readonly steps = new Map<string, number>();
  private readonly stepTotals: StepFold[] = [];
  private readonly names = new Map<string, number>();
  private readonly nameList: string[] = [''];
  private readonly totals = new Map<number, NameTotal>();
  private readonly usage = new AgentUsageFold();
  private spanCount = 0;
  private start = Infinity;
  private end = -Infinity;

  constructor(private readonly file: string) {}

  private stepOf(name: string): number {
    const known = this.steps.get(name);
    if (known !== undefined) return known;
    const step = -2 - this.stepTotals.length;
    this.stepTotals.push(new StepFold());
    this.steps.set(name, step);
    return step;
  }

  private aggregate(destination: number): StepFold | undefined {
    if (destination === NO_STEP) return undefined;
    if (destination < NO_STEP) return this.stepTotals[-2 - destination]!;
    const held = this.groups.get(destination);
    if (held !== undefined) return held;
    const created = new StepFold();
    this.groups.set(destination, created);
    return created;
  }

  private attach(root: number, destination: number): number {
    if (root === destination) return root;
    const source = this.groups.get(root);
    this.groups.delete(root);
    if (destination < 0) {
      this.slots.link(root, destination);
      if (source !== undefined) this.aggregate(destination)?.merge(source);
      return destination;
    }
    const target = this.groups.get(destination);
    const joined = this.slots.union(root, destination);
    this.groups.delete(destination);
    let combined = source ?? target;
    if (source !== undefined && target !== undefined) {
      const [big, small] = source.names.size >= target.names.size ? [source, target] : [target, source];
      big.merge(small);
      combined = big;
    }
    if (combined !== undefined) this.groups.set(joined, combined);
    return joined;
  }

  add(raw: RawTraceLine, line: number): void {
    const slot = this.ids.slot(raw.spanId);
    const page = this.slots.page(slot);
    const at = this.slots.at(slot);
    // OTLP span ids are unique. Repeated lines are still counted, but the
    // writer does not use the same id for two different spans.
    const parent = raw.parentSpanId === undefined ? 0 : this.ids.slot(raw.parentSpanId);
    const { start, end } = raw;
    let named: unknown;
    let stage: unknown;
    let rssStart = 0;
    let rssEnd = 0;
    let rssPeak = 0;
    for (const attribute of raw.attributes) {
      switch (attribute.key) {
        case 'madarch.step': named = valueOf(attribute); break;
        case 'madarch.stage': stage = valueOf(attribute); break;
        case 'process.rss.start': rssStart = rssValue(valueOf(attribute)); break;
        case 'process.rss.end': rssEnd = rssValue(valueOf(attribute)); break;
        case 'process.rss.peak': rssPeak = rssValue(valueOf(attribute)); break;
      }
    }
    named ??= stage;
    let destination = this.slots.find(slot);
    if (destination > 0) {
      const inherited = typeof named === 'string' && named !== '' ? this.stepOf(named)
        : parent === 0 ? NO_STEP : this.slots.find(parent);
      destination = this.attach(destination, inherited);
    }

    if (parent !== 0) {
      const parentPage = this.slots.page(parent);
      const i = this.slots.at(parent);
      const parentName = parentPage.name[i]!;
      const duration = parentPage.duration[i]!;
      const before = parentPage.covered[i]!;
      this.children.add(parentPage, i, start, end);
      const after = parentPage.covered[i]!;
      if (parentName !== 0 && after !== before) {
        const change = Math.max(0, duration - after) - Math.max(0, duration - before);
        if (change !== 0) {
          addName(this.totals, parentName, 0, change);
          const group = this.aggregate(this.slots.find(parent));
          if (group !== undefined) addName(group.names, parentName, 0, change);
        }
      }
    }

    let name = this.names.get(raw.name);
    if (name === undefined) {
      name = this.nameList.length;
      this.names.set(raw.name, name);
      this.nameList.push(raw.name);
    }
    const duration = end - start;
    const selfMs = Math.max(0, duration - page.covered[at]!);
    page.name[at] = name;
    page.duration[at] = duration;
    this.spanCount += 1;
    this.start = Math.min(this.start, start);
    this.end = Math.max(this.end, end);
    addName(this.totals, name, 1, selfMs);
    const group = this.aggregate(destination);
    if (group !== undefined) {
      addName(group.names, name, 1, selfMs);
      group.include(start, end, line, rssStart, rssPeak, rssEnd);
      if (raw.name === 'fill.step') group.plan(line, raw.spanId);
    }
    if (raw.name === 'agent.usage') this.usage.add({ name: raw.name, spanId: raw.spanId, attributes: attributesRecordOf(raw.attributes) });
  }

  private top(totals: ReadonlyMap<number, NameTotal>, limit: number): { name: string; count: number; selfMs: number }[] {
    return [...totals].map(([name, { count, selfMs }]) => ({ name: this.nameList[name]!, count, selfMs }))
      .sort((left, right) => right.selfMs - left.selfMs || (left.name < right.name ? -1 : 1)).slice(0, limit);
  }

  snapshot(): TraceRunSummaryValue {
    const startedAtMs = this.spanCount === 0 ? 0 : this.start;
    const endedAtMs = this.spanCount === 0 ? 0 : this.end;
    const wallMs = Math.max(0, endedAtMs - startedAtMs);
    const steps = [...this.steps].map(([step, destination]) => ({ step, aggregate: this.stepTotals[-2 - destination]! }))
      .sort((left, right) => left.aggregate.start - right.aggregate.start || (left.step < right.step ? -1 : 1))
      .map(({ step, aggregate }): StepReport => ({
        step, spanId: aggregate.planId,
        wallMs: Math.max(0, aggregate.end - aggregate.start),
        peakRssBytes: Math.max(aggregate.startRss, aggregate.peak > 0 ? aggregate.peak : aggregate.endRss),
        startRssBytes: aggregate.startRss,
        slowest: this.top(aggregate.names, STEP_NAMES),
      }));
    return {
      file: this.file,
      runId: this.file.split('/').pop()?.replace(/\.jsonl$/u, '') ?? '',
      report: {
        spanCount: this.spanCount,
        wallMs,
        names: this.top(this.totals, 20).map((held) => ({ ...held, percent: wallMs === 0 ? 0 : (held.selfMs / wallMs) * 100 })),
        agentUsage: this.usage.snapshot(),
      },
      steps,
      startedAtMs,
      endedAtMs,
    };
  }
}

function rssValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

interface TraceSnapshot<F, V> {
  readonly file: string;
  readonly stat: Stats;
  readonly cursor: TraceCursor;
  readonly lastName: string | undefined;
  readonly value: V;
  readonly active: { readonly fd: number; readonly fold: F } | undefined;
}

function statTracePath(file: string): Stats {
  return withSpanSync('fs.stat', { 'file.path': file }, () => statSync(file));
}

function sameGeneration(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameRevision(left: Stats, right: Stats): boolean {
  return left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

function canExtend(before: Stats, after: Stats): boolean {
  return sameGeneration(before, after) && (after.size > before.size || sameRevision(before, after));
}

const releaseTraceFd = new FinalizationRegistry<number>((fd) => closeSync(fd));

/** Owns one incremental projection and pins its open generation until it is reset or sealed. */
export class LiveTraceFile<F, V> {
  private held: TraceSnapshot<F, V> | undefined;
  private chunk: Buffer | undefined;
  private readonly pending = new Map<string, Promise<V>>();
  private latest: Promise<V> | undefined;

  constructor(
    private readonly createFold: (file: string) => F,
    private readonly add: (fold: F, raw: RawTraceLine, line: number) => void,
    private readonly snapshot: (fold: F) => V,
    private readonly keep: boolean = true,
  ) {}

  matches(file: string): boolean {
    return this.pending.has(file) || (this.latest === undefined && this.held?.file === file);
  }

  read(file: string, readChunk: ReadTraceChunk = readSync): Promise<V> {
    const pending = this.pending.get(file);
    if (pending !== undefined) return pending;
    const scan = () => this.scan(file, readChunk);
    const finish = () => {
      this.pending.delete(file);
      if (this.latest === result) this.latest = undefined;
    };
    const result = (this.latest === undefined ? scan() : this.latest.then(scan, scan)).finally(finish);
    this.pending.set(file, result);
    this.latest = result;
    return result;
  }

  private reset(): void {
    const active = this.held?.active;
    this.held = undefined;
    if (active !== undefined) {
      releaseTraceFd.unregister(this);
      closeSync(active.fd);
    }
  }

  private async scan(file: string, readChunk: ReadTraceChunk): Promise<V> {
    let fd: number | undefined;
    try {
      fd = openSync(file, 'r');
      const stat = fstatSync(fd);
      let previous = this.held;
      if (previous !== undefined && (previous.file !== file || !canExtend(previous.stat, stat))) {
        // Open before closing the old fd: it still pins the old inode during the comparison.
        this.reset();
        previous = undefined;
      }
      if (previous !== undefined && sameRevision(stat, previous.stat)) {
        if (!canExtend(stat, statTracePath(file))) throw traceError(file, previous.cursor.lines + 1, 'the trace changed during the read');
        return previous.value;
      }
      if (previous?.active === undefined) previous = undefined;
      const fold = previous?.active?.fold ?? this.createFold(file);
      const previousCursor = previous?.cursor ?? START;
      let lastName = previous?.lastName;
      let changed = previous === undefined;
      const scan = traceScan(file, fd, stat.size, previousCursor, (raw, line) => {
        this.add(fold, raw, line);
        lastName = raw.name;
        changed = true;
      }, true, this.chunk ??= Buffer.allocUnsafe(TRACE_CHUNK_BYTES), readChunk);
      let next = scan.next();
      while (!next.done) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        next = scan.next();
      }
      const cursor = next.value;
      const current = statTracePath(file);
      if (!canExtend(stat, current)) {
        throw traceError(file, cursor.lines + 1, 'the trace changed during the read');
      }
      const value = !changed && previous !== undefined ? previous.value : this.snapshot(fold);
      const sealed = lastName === 'trace.summary' && !cursor.tailAccepted && cursor.offset === stat.size && current.size === stat.size;
      if (sealed) {
        this.reset();
        this.held = { file, stat, cursor, lastName, value, active: undefined };
      } else if (this.keep) {
        if (previous?.active !== undefined) {
          this.held = { file, stat, cursor, lastName, value, active: previous.active };
        } else {
          this.held = { file, stat, cursor, lastName, value, active: { fd, fold } };
          releaseTraceFd.register(this, fd, this);
          fd = undefined;
        }
      } else {
        this.reset();
      }
      return value;
    } catch (error) {
      if (fd !== undefined || this.held?.file === file) this.reset();
      throw error;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}

const makeTraceSummary = (keep: boolean) => new LiveTraceFile(
  (file) => new TraceSummaryFold(file), (fold, raw, line) => fold.add(raw, line), (fold) => fold.snapshot(), keep,
);
// Only the active fill gets a retained index. Serial historical scans do not block the hot file.
const hotTraceSummary = makeTraceSummary(true);
const historicalTraceSummary = makeTraceSummary(false);

/** Read a summary from one strict snapshot, without keeping its index. */
export function summarizeTraceFile(file: string): TraceRunSummaryValue {
  return withSpanSync('trace.read', {}, () => {
    const fold = new TraceSummaryFold(file);
    readTraceFile(file, (raw, line) => fold.add(raw, line));
    return fold.snapshot();
  });
}

export class TraceSpanReader {
  constructor(private readonly readChunk: ReadTraceChunk = readSync) {}

  /** A live, one-shot read: the caller owns the array, not the reader. */
  read(file: string): TraceSpan[] {
    const spans: TraceSpan[] = [];
    readTraceFile(file, (raw) => { spans.push(traceSpanOf(raw)); }, true, this.readChunk);
    return spans;
  }

  readTraceRunSummary(file: string, hot = true): Promise<TraceRunSummaryValue> {
    const reader = hot || hotTraceSummary.matches(file) ? hotTraceSummary : historicalTraceSummary;
    return reader.read(file, this.readChunk);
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

interface TraceRunSummaryOptions { readonly store: string; readonly runId?: string; readonly live?: boolean }

function missingTrace(options: TraceRunSummaryOptions): never {
  const files = traceFiles(options.store);
  if (files.length === 0) raise(`the store holds no trace: its traces are one JSON lines file per run in ${join(options.store, 'traces')}, and a fill writes one`);
  raise(`the store holds no trace of run ${JSON.stringify(options.runId)}; its runs are ${files.map((one) => JSON.stringify(one.runId)).join(', ')}`);
}

/** The exact report fields the live run page consumes; the detailed CLI diagnostics are not collected. */
export function readTraceRunSummary(options: TraceRunSummaryOptions): TraceRunSummaryValue;
export function readTraceRunSummary(options: TraceRunSummaryOptions, reader: TraceSpanReader): Promise<TraceRunSummaryValue>;
export function readTraceRunSummary(options: TraceRunSummaryOptions, reader?: TraceSpanReader): TraceRunSummaryValue | Promise<TraceRunSummaryValue> {
  const file = options.runId === undefined
    ? traceFiles(options.store)[0]?.file
    : traceFileOf(options.store, reader === undefined ? options.runId.replace(/[^A-Za-z0-9._-]/gu, '-') : options.runId);
  if (reader !== undefined) {
    if (file === undefined) {
      return Promise.reject(Object.assign(traceError(join(options.store, 'traces'), 1, `the store holds no trace of run ${JSON.stringify(options.runId)}`), { code: 'ENOENT' }));
    }
    return reader.readTraceRunSummary(file, options.live);
  }
  if (file === undefined) return missingTrace(options);
  try { return summarizeTraceFile(file); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return missingTrace(options);
    throw error;
  }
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
