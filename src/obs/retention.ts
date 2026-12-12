/**
 * Retention of the raw telemetry a store keeps (decision 0039, items 11 and 33): the spans and logs of a run
 * under `<store>/traces`, and the agent journal under `<store>/journal`, are raw streams and not facts — what a
 * run did that matters is in the graph. A machine's settings say how long they stand and how many bytes they may
 * take, and the oldest records go first whichever limit is reached.
 *
 * The defaults are the owner's: the most detailed logs stand three days («Пусть у нас очень подробные логи там
 * хранятся 3 дня. Можно ограничить еще по размеру, по возрасту.»). The byte budget is an explicit machine
 * setting and is not guessed here: a machine that names none is bounded by age alone. The count of runs
 * (`traceRuns`) is the older bound and stands beside them.
 */
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { trace as otelTrace } from '@opentelemetry/api';

/** How long the most detailed raw records stand when a machine names no other bound: three days. */
export const DEFAULT_RAW_DAYS = 3;

/** What one machine's settings say about the raw telemetry it keeps. */
export interface RawRetention {
  /** How long one record stands, in days: `traceRetentionDays`, three when it is left out. */
  readonly days: number;
  /** How many bytes the raw records may take together, or null for no byte bound (`traceRetentionBytes`). */
  readonly bytes: number | null;
  /** How many runs' traces stand at most (`traceRuns`, twenty when it is left out). */
  readonly runs: number;
}

/** The raw telemetry a store keeps, by the folder it stands in: spans and logs, and the agent journal. */
export const RAW_TELEMETRY_FOLDERS: readonly string[] = ['traces', 'journal'];

/** What one sweep removed, and what it kept. */
export interface RetentionSweep {
  readonly removed: readonly string[];
  readonly keptBytes: number;
  readonly keptRuns: number;
}

/** The folders a run's record keeps beside its trace: its agent units' exchanges, its plugin runs' standard error, and
 * the refusals its attempt recorded for replay (ALX-3711). */
const SIDE_SUFFIXES: readonly string[] = ['.agents', '.plugins', '.failures'];

/**
 * The trace files a writer holds open in this process (ALX-2211): a sweep leaves every one of them alone, not only the
 * trace that asked for it. Without the registry two writers in one store removed each other's record, and the first
 * went on writing into a file nothing could read any more.
 */
const openWriters = new Set<string>();

/** Holds one open trace's file: no sweep removes it, its log or its side folders while its writer runs. */
export function holdTraceWriter(traceFile: string): void {
  openWriters.add(traceFile);
}

/** Releases one trace's file, and forgets the side bytes noted for it: the run is over. */
export function releaseTraceWriter(traceFile: string): void {
  openWriters.delete(traceFile);
  sideBytes.delete(traceFile);
}

/**
 * What a run's side records (`.agents`, `.plugins`) took since the store last weighed them, by trace file. The writers
 * note their own bytes as they land (ALX-2211): a folder measured only at a sweep let a plugin's standard error grow the
 * record past the machine's byte bound between two sweeps.
 */
const sideBytes = new Map<string, number>();

/** How many side folders the registry holds before the oldest entry goes: a process keeps a handful of runs' weights. */
const SIDE_BYTES_ENTRIES = 64;

/** The trace file one run's side folder belongs to: `<dir>/<run>.agents` and `<dir>/<run>.plugins` name `<dir>/<run>.jsonl`. */
function traceFileOfSideFolder(folder: string): string | undefined {
  for (const suffix of SIDE_SUFFIXES) if (folder.endsWith(suffix)) return `${folder.slice(0, -suffix.length)}.jsonl`;
  return undefined;
}

/** Notes the bytes one run's side folder took, for the byte bound its trace stands under. */
export function noteSideBytes(folder: string, bytes: number): void {
  const file = traceFileOfSideFolder(folder);
  if (file === undefined || !Number.isFinite(bytes) || bytes <= 0) return;
  if (!sideBytes.has(file) && sideBytes.size >= SIDE_BYTES_ENTRIES) {
    const oldest = sideBytes.keys().next();
    if (!oldest.done) sideBytes.delete(oldest.value);
  }
  sideBytes.set(file, (sideBytes.get(file) ?? 0) + bytes);
}

/** The bytes one run's side records took since the store last weighed them: what the bound must add to the trace. */
export function sideBytesSinceWeigh(traceFile: string): number {
  return sideBytes.get(traceFile) ?? 0;
}

/** The store weighed one run's side folders: what they grew by since is counted in the bytes it kept. */
export function forgetSideBytes(traceFile: string): void {
  sideBytes.delete(traceFile);
}

/** How many sweeps run right now: a sweep's own spans are no part of the run's record, and writing them asked for more. */
let runningSweeps = 0;

/** Whether a sweep is running in this process (ALX-2211): the trace layer records no span of one. */
export function isSweeping(): boolean {
  return runningSweeps > 0;
}

/**
 * The bytes of the record a run keeps beside its trace: its exchanges and its plugins' standard error count toward the
 * machine's byte bound as the trace does, so a budget that only weighed the spans would let the side files grow past it.
 */
function sideBytesOf(traceFile: string): number {
  const span = otelTrace.getTracer('madarch', '1.0.0').startSpan('trace.sideBytes', { attributes: { 'file.path': traceFile } });
  const bytesOfFolder = (folder: string): number => {
    let total = 0;
    let names: string[];
    try { names = readdirSync(folder); } catch { return 0; }
    for (const name of names) {
      const path = join(folder, name);
      try {
        const stat = statSync(path);
        total += stat.isDirectory() ? bytesOfFolder(path) : stat.size;
      } catch { /* a file removed between the listing and the read takes no bytes */ }
    }
    return total;
  };
  try {
    const stem = traceFile.slice(0, -'.jsonl'.length);
    let total = 0;
    for (const suffix of SIDE_SUFFIXES) {
      const folder = `${stem}${suffix}`;
      let names: string[];
      try { names = readdirSync(folder); } catch { continue; }
      for (const name of names) {
        const path = join(folder, name);
        try {
          const stat = statSync(path);
          total += stat.isDirectory() ? bytesOfFolder(path) : stat.size;
        } catch { /* a file removed between the listing and the read takes no bytes */ }
      }
    }
    span.setAttribute('file.bytes', total);
    return total;
  } finally {
    span.end();
  }
}

/**
 * Removes the raw records a machine's retention says go, oldest first: by age, then by total size, then by the
 * number of runs. Whichever bound is reached first removes the oldest records first; a record inside every bound
 * stays, and a run's log goes with its trace. The trace opening this sweep and every trace a writer holds open count
 * toward the limits but cannot be removed while they write. A run's record includes what it keeps beside its trace
 * (`<run>.agents`, `<run>.plugins`), so the byte bound weighs the whole record. The byte bound is the store's: `traces`
 * and `journal` stand under one budget, so the room a write needs is freed wherever the oldest record lies. Answers what
 * it removed and the bytes and runs it kept.
 */
export function sweepRawTelemetry(store: string, retention: RawRetention, now: number = Date.now(), activeTrace?: string, reserveBytes: number = 0): RetentionSweep {
  const span = otelTrace.getTracer('madarch', '1.0.0').startSpan('telemetry.retention', {
    attributes: { 'madarch.store': store, 'madarch.retention.days': retention.days, 'madarch.retention.bytes': retention.bytes ?? -1, 'madarch.retention.runs': retention.runs },
  });
  runningSweeps += 1;
  const removed: string[] = [];
  let keptBytes = 0;
  let keptRuns = 0;
  try {
    const oldest = now - Math.max(0, retention.days) * 24 * 60 * 60 * 1000;
    // Every record of every raw folder in one list: the byte bound is the store's, so the oldest record goes first
    // whichever folder it lies in (ALX-2211). A trace before its log, and code point order breaks a tie.
    const records: { file: string; at: number; bytes: number; trace: boolean }[] = [];
    for (const name of RAW_TELEMETRY_FOLDERS) {
      const folder = join(store, name);
      if (!existsSync(folder)) continue;
      for (const file of readdirSync(folder)) {
        if (!file.endsWith('.jsonl')) continue;
        const path = join(folder, file);
        const stat = statSync(path);
        const trace = !file.endsWith('.log.jsonl');
        // A trace's record is its line file plus what it keeps beside it: a budget that ignored the side files would
        // let them grow past the machine's bound.
        records.push({ file: path, at: stat.mtimeMs, bytes: stat.size + (trace ? sideBytesOf(path) : 0), trace });
      }
    }
    records.sort((left, right) => left.at - right.at || (left.file < right.file ? -1 : left.file > right.file ? 1 : 0));
    // Every trace a writer holds open stays, and so does the one this sweep runs under: another writer's record is no
    // more removable than this one's, and a slot is reserved for each (ALX-2211).
    const holding = new Set(openWriters);
    if (activeTrace !== undefined) holding.add(activeTrace);
    const traces = records.filter((record) => record.trace);
    const inactiveTraces = traces.filter((record) => !holding.has(record.file));
    const availableRuns = Math.max(0, retention.runs - (traces.length - inactiveTraces.length));
    const keptTraces = new Set(inactiveTraces.slice(Math.max(0, inactiveTraces.length - availableRuns)).map((record) => record.file));
    const gone = new Set<string>();
    // The write a caller is about to make counts toward the bound: a sweep frees the room for it, oldest first.
    let bytes = records.reduce((sum, record) => sum + record.bytes, 0) + reserveBytes;
    const traceOfRecord = (record: { file: string; trace: boolean }): string | undefined =>
      record.trace ? record.file : record.file.endsWith('.log.jsonl') ? `${record.file.slice(0, -'.log.jsonl'.length)}.jsonl` : undefined;
    for (const record of records) {
      if (gone.has(record.file)) continue;
      const traceOf = traceOfRecord(record);
      // A trace a writer holds open keeps its log and its side folders as well.
      if (traceOf !== undefined && holding.has(traceOf)) continue;
      const byAge = record.at < oldest;
      // The count of runs bounds runs: a journal record is bounded by age and bytes, not by how many fills stand.
      const byRuns = traceOf !== undefined && !keptTraces.has(traceOf);
      const byBytes = retention.bytes !== null && bytes > retention.bytes;
      if (!byAge && !byRuns && !byBytes) continue;
      // A trace goes with its log: the pair is one run's record, and half of it states nothing.
      const log = record.trace ? `${record.file.slice(0, -'.jsonl'.length)}.log.jsonl` : null;
      const withLog = record.trace ? [record, records.find((other) => !other.trace && other.file === log)] : [record];
      for (const held of withLog) {
        if (held === undefined || gone.has(held.file)) continue;
        rmSync(held.file, { force: true });
        gone.add(held.file);
        removed.push(held.file);
        bytes -= held.bytes;
        // One run's own records stand beside its trace (madarch-64o5.88): its agent units' exchanges and its plugin
        // runs' standard error go with it, as its log does.
        if (held.trace) {
          forgetSideBytes(held.file);
          const stem = held.file.slice(0, -'.jsonl'.length);
          for (const suffix of SIDE_SUFFIXES) {
            const beside = `${stem}${suffix}`;
            if (!existsSync(beside)) continue;
            rmSync(beside, { recursive: true, force: true });
            removed.push(beside);
          }
        }
      }
    }
    const standing = records.filter((record) => !gone.has(record.file));
    keptBytes = standing.reduce((sum, record) => sum + record.bytes, 0);
    keptRuns = standing.filter((record) => record.trace).length;
    span.setAttribute('madarch.retention.removed', removed.length);
    span.setAttribute('madarch.retention.keptBytes', keptBytes);
    return { removed, keptBytes, keptRuns };
  } finally {
    span.end();
    runningSweeps -= 1;
  }
}
