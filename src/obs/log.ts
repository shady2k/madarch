/**
 * One structured logger (madarch-8bdc.2.5, item 1; ALX-3198): Pino writes the
 * record — one JSON line per call, carrying the trace id and the span id of the
 * work that wrote it, so a log line leads to its span. The line is appended to
 * the run's log beside its trace in `<store>/traces/<run>.log.jsonl`, and to the
 * outside copy when `MADARCH_TRACE_OUTPUT` names one.
 *
 * The engine owns the destinations and the levels; the encoder, the level
 * filtering, the timestamp and the error shape are the library's. A record is
 * `{"level":"info","time":"2026-12-08T06:30:00.000Z","traceId":"…","spanId":"…",
 * "message":"…",…fields}` — the field names the readers already know
 * (`src/knowledge/logs.ts`): `message`, `time` as ISO 8601, the level as its
 * name, `traceId`/`spanId` when a span is open, and whatever the caller names —
 * `runId`, `unitId`, `kind`, `path` and the rest.
 *
 * A level is a level: `debug` is the work's own detail, `info` what a person
 * watching the run wants, `warn` something answered short of what was asked,
 * `error` something that failed. An error record names its file, line and full
 * path; the fill path writes through these calls instead of `console.*`.
 *
 * Nothing here accepts a source line, a document, a prompt or the values a
 * statement was given. A caller that has such text has nothing to log with.
 */
import { appendFileSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import pino, { type DestinationStream } from 'pino';
import { clusterDigest, consumeStartupContext, startupContextFields, startupEnabled } from './startup-context.js';
import { processStartTicks, startupClock } from './startup-platform.js';
import { currentSpan, currentTrace, startSpan } from './trace.js';

type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Readonly<Record<string, unknown>>;

/** The quietest level the engine writes: its `debug` calls are the work's own detail. */
const minimum: LogLevel = 'info';

/**
 * The level of the call being written: Pino hands the line to the destination it was built for, and the
 * destination routes by what the call was, not by reading the line back.
 */
let calledAt: LogLevel = 'info';

/** An error as the record states it: its name, its message and its stack, or the text of what was thrown. */
function errorRecordOf(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return { name: error.name, message: error.message, ...(error.stack === undefined ? {} : { stack: error.stack }) };
  }
  if (typeof error === 'string') return { message: error };
  try { return { message: JSON.stringify(error) ?? String(error) }; } catch { return { message: String(error) }; }
}

/**
 * Where a record goes: the run's log files while one is open, and the process's own stream — every record of a run
 * that asked for it, and a process with no run only its warnings and failures, which is what a command's output was.
 */
const destination: DestinationStream = {
  write(line: string): void {
    const run = currentTrace();
    const console = run !== undefined && !run.closed ? run.console : calledAt === 'warn' || calledAt === 'error';
    if (run !== undefined && !run.closed) {
      try { appendFileSync(run.logFile, line, 'utf8'); } catch { /* the log is evidence, not the work */ }
      if (run.outputLogFile !== undefined) {
        try { appendFileSync(run.outputLogFile, line, 'utf8'); } catch { /* outside evidence must not fail the work */ }
      }
    }
    if (console) (calledAt === 'warn' || calledAt === 'error' ? process.stderr : process.stdout).write(line);
  },
};

const logger = pino({
  level: minimum,
  // A record states the run it belongs to through its trace and span, not the process it happened to run in.
  base: undefined,
  messageKey: 'message',
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: (label) => ({ level: label }) },
  // The span open in this piece of work, so a line leads to its span; a line outside a span says nothing of one.
  mixin: () => {
    const context = currentSpan()?.spanContext();
    return context === undefined || context.traceId === '' ? {} : { traceId: context.traceId, spanId: context.spanId };
  },
  serializers: { error: errorRecordOf },
}, destination);

/** One record, at one level: Pino builds, filters and encodes it; the destination decides where it lands. */
function write(level: LogLevel, message: string, fields: LogFields, error?: unknown): void {
  calledAt = level;
  const held = error === undefined ? fields : { ...fields, error };
  switch (level) {
    case 'debug': logger.debug(held, message); return;
    case 'info': logger.info(held, message); return;
    case 'warn': logger.warn(held, message); return;
    case 'error': logger.error(held, message); return;
  }
}

/** The logger the fill path uses. */
export const log = {
  debug: (message: string, fields: LogFields = {}): void => write('debug', message, fields),
  info: (message: string, fields: LogFields = {}): void => write('info', message, fields),
  warn: (message: string, fields: LogFields = {}): void => write('warn', message, fields),
  /**
   * A failure: its message, its file, its line and the full path of the thing it
   * failed on, in the record's own fields.
   */
  error: (message: string, fields: LogFields = {}, error?: unknown): void => write('error', message, fields, error),
};

/** Closed startup edge vocabulary; no caller-provided payload or error text. */
export type StartupOutcome = 'ok' | 'error' | 'reused' | 'unknown' | 'cancelled' | 'skipped' | 'absent' | 'unresponsive' | 'stopped' | 'acknowledged' | 'acquired' | 'busy';
export interface StartupEvidence {
 readonly identity?: 'observed' | 'verified' | 'unknown';
 readonly postmasterPid?: number;
 readonly postmasterTicks?: string;
 readonly holder?: 'gone' | 'held' | 'released' | 'unreadable' | 'absent';
 readonly probe?: 'answered' | 'failed' | 'other' | 'skipped' | 'unavailable';
 readonly command?: 'exit' | 'signal' | 'timeout' | 'launch-error' | 'none';
 readonly code?: number;
 readonly signal?: 'none' | 'term' | 'kill';
 readonly childPid?: number;
}
export type StartupTerminal = (outcome: StartupOutcome, evidence?: StartupEvidence) => void;
export type StartupRole = 'cli' | 'launcher' | 'daemon' | 'api' | 'fill' | 'fixture';
let startupRole: StartupRole = 'cli';
const roleScope = new AsyncLocalStorage<StartupRole>();
export function withStartupRole<T>(role: StartupRole, work: () => T): T { return roleScope.run(role, work); }
let startupInstance: string | undefined;
let startupSequence = 0;
let startupPair = 0;
const schemaScope = new AsyncLocalStorage<string>();
export function withStartupPreparation<T>(dataDir: string, work: () => T): T { return schemaScope.run(dataDir, work); }
export function startupPreparation(): string | undefined { return schemaScope.getStore(); }
const startupScope = new AsyncLocalStorage<{ operation?: string }>();
export function startupEntry(role: StartupRole): void { consumeStartupContext(); startupRole = role; }
export function withStartupContext<T>(operation: string | undefined, work: () => T): T {
 return startupScope.run(operation === undefined ? {} : { operation }, work);
}
export function startupOperation(): string | undefined { return startupScope.getStore()?.operation; }
export function startupBegin(phase: string, dataDir?: string): StartupTerminal {
 if (!startupEnabled()) return () => {};
 try {
 startupInstance ??= randomUUID();
 const pair = String(++startupPair);
 const cluster = dataDir === undefined ? undefined : clusterDigest(dataDir);
 const operation = startupOperation();
 const role = roleScope.getStore() ?? startupRole;
 const run = currentTrace();
 const phaseSpan = run === undefined || run.closed ? undefined : startSpan(phase, {
  'startup.pair': pair, 'startup.instance': startupInstance,
  ...(cluster === undefined ? {} : { 'startup.cluster': cluster }),
  ...(operation === undefined ? {} : { 'startup.operation': operation }),
 });
 const span = phaseSpan?.spanContext();
 const emit = (edge: 'begin' | 'terminal', outcome?: StartupOutcome, evidence?: StartupEvidence): void => {
  try {
   const record = { version: 1, ...startupContextFields(), instance: startupInstance, pid: process.pid,
    role, sequence: ++startupSequence, pair, phase, edge, ...startupClock(),
    startTicks: processStartTicks(process.pid), cluster, operation, outcome, ...evidence,
    ...(span === undefined ? {} : { traceId: span.traceId, spanId: span.spanId }) };
   writeSync(2, `${JSON.stringify(record)}\n`);
  } catch { /* evidence loss cannot change the product result */ }
 };
 emit('begin'); let ended = false;
 return (outcome, evidence) => {
  if (ended) return;
  ended = true;
  emit('terminal', outcome, evidence);
  try {
   phaseSpan?.setAttribute('startup.outcome', outcome);
   for (const [key, value] of Object.entries(evidence ?? {})) if (value !== undefined) phaseSpan?.setAttribute(`startup.${key}`, value);
   phaseSpan?.end();
  } catch { /* trace failure cannot change the product result */ }
 };
 } catch { return () => {}; }
}
