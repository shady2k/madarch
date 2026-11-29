/**
 * What a fill has done so far, read from its trace (madarch-8bdc.2.5, item 1):
 * the units each step planned and each stage published, failed or blocked, the
 * last thing the run did, and the last pass of the scheduler.
 *
 * This is what the MCP server's "graph building" answer says: the trace is the
 * one record, and this reads it as it is written rather than keeping a second
 * count beside it.
 *
 * A status poll reads the fill's progress every few seconds. The fold is kept
 * per reader and advanced only by the lines the file grew: each poll folds the
 * appended lines into the same small state (a stage map, a plan map and a few
 * counters — O(stages), never a `TraceSpan[]`), and a trace that did not grow
 * answers the same `FillProgress` object it answered before. The file is read
 * in 1 MiB chunks like the trace report: a live file's incomplete trailing
 * line stays unread until its writer completes it.
 */
import { LiveTraceFile, readTraceFile, type RawTraceLine, type TraceSpanReader } from './trace-report.js';
import { traceFileOf } from './trace.js';

/** What one stage has done so far. */
interface StageProgress {
  readonly planned: number;
  readonly published: number;
  readonly failed: number;
  readonly blocked: number;
}

/** One scheduler pass, as its span states it. */
interface PassProgress {
  readonly pass: number;
  readonly units: number;
  readonly ms: number;
  readonly phases: Readonly<Record<string, number>>;
}

/** The fill's state as its trace tells it. */
export interface FillProgress {
  /** How many spans the trace holds: a run whose units have not landed still says how far it is. */
  readonly spans: number;
  readonly planned: number;
  readonly published: number;
  readonly failed: number;
  readonly blocked: number;
  readonly stages: Readonly<Record<string, StageProgress>>;
  readonly last: string | null;
  readonly pass: PassProgress | null;
}

/** The raw-record accessors: a trace line's OTLP attribute array, read without building an attributes map. */
function rawTextOf(attributes: readonly { readonly key?: string; readonly value?: Record<string, unknown> }[], key: string): string | undefined {
  for (const attribute of attributes) {
    if (attribute.key !== key) continue;
    const held = attribute.value;
    if (held === undefined) return undefined;
    const value = held['stringValue'];
    if (typeof value === 'string' && value !== '') return value;
    return undefined;
  }
  return undefined;
}

function rawNumberOf(attributes: readonly { readonly key?: string; readonly value?: Record<string, unknown> }[], key: string): number | undefined {
  for (const attribute of attributes) {
    if (attribute.key !== key) continue;
    const held = attribute.value;
    if (held === undefined) return undefined;
    const raw = 'intValue' in held ? Number(held['intValue']) : held['doubleValue'];
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    return undefined;
  }
  return undefined;
}

/** The fold kept from one read of one trace: the aggregates a poll advances, and nothing per span. */
interface FillFold {
  readonly stages: Map<string, { planned: number; published: number; failed: number; blocked: number }>;
  readonly plannedByStep: Map<string, number>;
  published: number;
  failed: number;
  blocked: number;
  last: string | null;
  newest: string | null;
  pass: PassProgress | null;
  totalLines: number;
}

function newFillFold(): FillFold {
  return { stages: new Map(), plannedByStep: new Map(), published: 0, failed: 0, blocked: 0, last: null, newest: null, pass: null, totalLines: 0 };
}

function stageOf(fold: FillFold, stage: string): { planned: number; published: number; failed: number; blocked: number } {
  const held = fold.stages.get(stage) ?? { planned: 0, published: 0, failed: 0, blocked: 0 };
  fold.stages.set(stage, held);
  return held;
}

/** Folds one raw trace line into the progress state: the span's own fields, read without a `TraceSpan` or an attributes map. */
function foldRawTraceLine(fold: FillFold, line: RawTraceLine): void {
  const name = line.name;
  if (name.startsWith('fill.') || name.startsWith('scheduler.')) fold.newest = name;
  if (name === 'fill.step') {
    const step = rawTextOf(line.attributes, 'madarch.step');
    const units = rawNumberOf(line.attributes, 'madarch.units');
    if (step !== undefined && units !== undefined) fold.plannedByStep.set(step, Math.max(fold.plannedByStep.get(step) ?? 0, units));
  }
  if (name === 'fill.unit') {
    const stage = rawTextOf(line.attributes, 'madarch.stage') ?? '';
    const outcome = rawTextOf(line.attributes, 'madarch.outcome') ?? 'none';
    const held = stageOf(fold, stage);
    if (outcome === 'published' || outcome === 'replayed') { held.published += 1; fold.published += 1; }
    if (outcome === 'failed') { held.failed += 1; fold.failed += 1; }
    if (outcome === 'blocked') { held.blocked += 1; fold.blocked += 1; }
    fold.last = `${name} ${rawTextOf(line.attributes, 'madarch.unit') ?? ''} (${outcome})`;
  }
  if (name === 'scheduler.pass') {
    const phases: Record<string, number> = {};
    for (const attribute of line.attributes) {
      if (attribute.key !== undefined && attribute.key.startsWith('madarch.phase.') && typeof attribute.value === 'object' && attribute.value !== null) {
        const held = 'intValue' in attribute.value ? Number(attribute.value['intValue']) : attribute.value['doubleValue'];
        if (typeof held === 'number' && Number.isFinite(held)) phases[attribute.key.slice('madarch.phase.'.length)] = held;
      }
    }
    const pass = rawNumberOf(line.attributes, 'madarch.pass') ?? 0;
    const units = rawNumberOf(line.attributes, 'madarch.units') ?? 0;
    fold.pass = { pass, units, ms: line.end - line.start, phases };
    fold.last = `scheduler pass ${String(pass)} on ${String(units)} units took ${((line.end - line.start) / 1000).toFixed(1)}s`;
  }
  fold.totalLines += 1;
}

/** The progress the fold now states. */
function fillProgressOfFold(fold: FillFold): FillProgress {
  for (const [step, units] of fold.plannedByStep) stageOf(fold, step).planned = units;
  const stages: Record<string, StageProgress> = {};
  const ordered = [...fold.stages].sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  for (const [stage, progress] of ordered) stages[stage] = { ...progress };
  return {
    spans: fold.totalLines,
    planned: [...fold.plannedByStep.values()].reduce((sum, units) => sum + units, 0),
    published: fold.published,
    failed: fold.failed,
    blocked: fold.blocked,
    stages,
    last: fold.last ?? fold.newest,
    pass: fold.pass,
  };
}

/** Each live reader keeps one progress projection, independently of its summary. */
const heldProgress = new WeakMap<TraceSpanReader, LiveTraceFile<FillFold, FillProgress>>();

/** The progress of one trace file: strict when read once, live when polled. */
export function readFillProgress(file: string): FillProgress;
export function readFillProgress(file: string, reader: TraceSpanReader): Promise<FillProgress>;
export function readFillProgress(file: string, reader?: TraceSpanReader): FillProgress | Promise<FillProgress> {
  if (reader === undefined) {
    const fold = newFillFold();
    readTraceFile(file, raw => foldRawTraceLine(fold, raw));
    return fillProgressOfFold(fold);
  }
  let live = heldProgress.get(reader);
  if (live === undefined) {
    live = new LiveTraceFile(newFillFold, foldRawTraceLine, fillProgressOfFold);
    heldProgress.set(reader, live);
  }
  return live.read(file);
}

/** No run has written a span yet: what a reader sees before the first one is written. */
const NOTHING: FillProgress = { spans: 0, planned: 0, published: 0, failed: 0, blocked: 0, stages: {}, last: null, pass: null };

/**
 * The progress of one run in a store, by its run id: a store that also holds
 * another run's trace (a server's own, a fill of another commit) answers the
 * run asked for and never the newest file that happens to be there.
 */
export async function readFillProgressOf(store: string, runId: string, reader: TraceSpanReader): Promise<FillProgress> {
  const file = traceFileOf(store, runId);
  if (file === undefined) return NOTHING;
  try {
    return await readFillProgress(file, reader);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return NOTHING;
  }
}
