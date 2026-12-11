/**
 * The phase record of one fill attempt's agent commands and the replay of a refusal (ALX-3711, the audit's
 * 0-LLM trace diagnosis): every command the agent asks the attempt for is written to the run's own trace with the
 * phase it belongs to — `discover`, `read`, `write`, `finish` — and the identity of the attempt it ran under
 * (`run / unit / generation / attempt`), the machine code of a refusal and the path it names, the coverage a read
 * reported, the UID and line range of the text it took, its evidence base, and the receipt a write stood under.
 * A command whose phase the vocabulary does not name is marked `unknown`; the record never guesses one.
 *
 * The record is the run's trace line, not a second store of the graph: a reader who has the trace answers "did the
 * unit find the text, what did the writer accept, why did the command fail" without opening the graph. The
 * existing records beside the trace are left as they were: `<stem>.agents/*.json` keeps an agent unit's exchange,
 * `<stem>.plugins/*.log` a plugin's standard error, and a refusal's argv and standard input stand in their own
 * `<stem>.failures/*.jsonl`.
 *
 * A refusal is kept exactly as the agent sent it — the command's argv and its standard input — so the same request
 * can be answered again against a clean snapshot of the same product (`replayAgentFailure`): no model, no prompt,
 * no agent process, and the same machine code and the same path as the recorded run.
 */
import { appendFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SpanStatusCode, type AttributeValue } from '@opentelemetry/api';
import { byCodePoint } from '../model/order.js';
import { noteSideBytes } from '../obs/retention.js';
import { startSpan, withSpan, withSpanSync } from '../obs/trace.js';
import { agentFailureFolder, recordFileName } from './run-records.js';
import type { UnitBoundStop } from './unit-bound.js';

/** Where this module's own failures stand: its source path, never the path of the file the engine was bundled into. */
const WHERE = 'src/fill/agent-phase.ts';

/** The schema tag of one recorded refusal, so a reader knows what it read. */
export const AGENT_FAILURE_SCHEMA = 'madarch.agent-failure@1';

/**
 * The phases of one fill attempt, as the audit names them: a `discover` of the schema and the search, a `read` of an
 * entity and its text, a `write` of facts, and the `finish` marker. `unknown` is the phase of a command the
 * vocabulary does not name — a raw graph query, the declaration request — and is written as it is, never guessed.
 */
export const AGENT_PHASES = ['discover', 'read', 'write', 'finish', 'unknown'] as const;
export type AgentPhase = (typeof AGENT_PHASES)[number];

/** The phase each command of a fill attempt belongs to, as the audit's table of discover → read → write states it. */
const PHASE_OF_TOOL: Readonly<Record<string, AgentPhase>> = {
  graph_overview: 'discover',
  search_entities: 'discover',
  get_entities: 'read',
  read_text: 'read',
  graph_text: 'read',
  put_entities: 'write',
  put_relations: 'write',
  retract_facts: 'write',
  open_question: 'write',
  report_problem: 'write',
  finish_fill: 'finish',
  graph_query: 'unknown',
  describe: 'unknown',
};

/** The argv the scoped CLI builds for one tool: the same command a person reads in the agent's workspace guide. */
const ARGV_OF_TOOL: Readonly<Record<string, readonly string[]>> = {
  graph_overview: ['madarch', 'graph', 'schema', '--json'],
  search_entities: ['madarch', 'graph', 'search', '--json'],
  get_entities: ['madarch', 'graph', 'show', '--json'],
  read_text: ['madarch', 'graph', 'text', '--json'],
  graph_query: ['madarch', 'graph', 'query', '--json'],
  graph_text: ['madarch', 'graph', 'query-text', '--json'],
  put_entities: ['madarch', 'fill', 'put-entities', '--json'],
  put_relations: ['madarch', 'fill', 'put-relations', '--json'],
  retract_facts: ['madarch', 'fill', 'retract-facts', '--json'],
  open_question: ['madarch', 'fill', 'open-question', '--json'],
  report_problem: ['madarch', 'fill', 'report-problem', '--json'],
  finish_fill: ['madarch', 'fill', 'finish', '--json'],
};

/** The phase of one command of a fill attempt; a name the vocabulary does not hold is `unknown`, never a guess. */
export function agentPhaseOfTool(tool: string): AgentPhase {
  return PHASE_OF_TOOL[tool] ?? 'unknown';
}

/**
 * The argv the scoped CLI used for one command — `graph/search`, `fill/put_entities` — or undefined for a name the
 * vocabulary does not hold, which is then not replayable rather than replayed under an invented command.
 */
export function agentArgvOf(command: string): readonly string[] | undefined {
  const [group, tool = ''] = command.split('/');
  if (tool === 'describe') return group === 'graph' || group === 'fill' ? ['madarch', group, 'describe', '--json'] : undefined;
  return ARGV_OF_TOOL[tool];
}

/** The identity of the attempt one command ran under: the run, the unit, and the generation and attempt of its turn. */
export interface AgentPhaseIdentity {
  readonly run: string;
  readonly unit: string;
  readonly generation?: number;
  readonly attempt?: number;
}

/**
 * Why the run stopped the turn, as the engine's own bounds state it: the run's token cap (`tokens`), the loop
 * breaker (`loop`), the agent's or the run's time (`agent-time`, `run-time`), a plugin's silence, an answer the
 * engine cannot take, or the run's own spend pausing it (`pause`).
 */
export interface AgentStopReason {
  readonly bound: UnitBoundStop['bound'];
  readonly words: string;
}

/** What one command of the attempt was: the address the agent asked, its name, and the standard input it sent. */
export interface AgentCommandCall {
  /** The address of the command, `<group>/<tool>`. */
  readonly command: string;
  /** The command's own name, as the attempt's server names it. */
  readonly tool: string;
  /** The exact standard input the agent sent: kept for a refusal's replay and for no other event. */
  readonly stdin: string;
}

/** What the attempt answered one command with: the tool answer, whether it was a refusal, and a malformed input. */
export interface AgentCommandOutcome {
  readonly answer: unknown;
  readonly isError: boolean;
  readonly inputError?: string | undefined;
}

/** One refusal of the attempt, as it is kept for replay: the same argv and standard input answer the same code. */
export interface AgentFailureRecord {
  readonly schema: typeof AGENT_FAILURE_SCHEMA;
  readonly at: string;
  readonly run: string;
  readonly unit: string;
  readonly generation?: number;
  readonly attempt?: number;
  readonly phase: AgentPhase;
  readonly command: string;
  readonly tool: string;
  /** The argv the scoped CLI used, when the vocabulary holds the command; a name it does not hold keeps none. */
  readonly argv?: readonly string[];
  readonly stdin: string;
  /** The HTTP status the attempt answered: 400 for a malformed input, 422 for a refusal of the command. */
  readonly status: number;
  readonly error?: { readonly code?: string; readonly path?: string; readonly message?: string };
}

/** The characters one text attribute holds before it is cut: a trace line stays a line a person can read. */
const ATTRIBUTE_CHARACTERS = 1_024;

function cut(text: string): { text: string; cut: boolean } {
  return text.length <= ATTRIBUTE_CHARACTERS ? { text, cut: false } : { text: text.slice(0, ATTRIBUTE_CHARACTERS), cut: true };
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The error a tool answer carries, as the agent reads it. */
function errorOf(answer: unknown): { code?: string; path?: string; message?: string } | undefined {
  const error = objectOf(objectOf(answer)?.['error']);
  if (error === undefined) return undefined;
  const code = stringOf(error['code']);
  const path = typeof error['path'] === 'string' ? error['path'] : undefined;
  const message = stringOf(error['message']);
  if (code === undefined && path === undefined && message === undefined) return undefined;
  return { ...(code === undefined ? {} : { code }), ...(path === undefined ? {} : { path }), ...(message === undefined ? {} : { message }) };
}

/** One row of a write's receipt, as the answer states it: what stands, and where it was left out and why. */
interface ReceiptRow {
  readonly index?: number;
  readonly status?: string;
  readonly uid?: string;
  readonly code?: string;
  readonly path?: string;
}

/**
 * The facts one command's answer holds, as the trace states them: the refusal's code and path, a read's coverage,
 * UID and line range, its evidence base, and the receipt a write stands under with its accepted and rejected rows.
 * The facts are read from the answer and from nothing else: a command that answered nothing states nothing.
 */
export function agentCommandFacts(tool: string, outcome: AgentCommandOutcome): Record<string, AttributeValue> {
  const answer = objectOf(outcome.answer);
  const facts: Record<string, AttributeValue> = {};
  const data: Record<string, unknown> = objectOf(answer?.['data']) ?? {};
  // The status the agent read beside the answer, read from the same facts the server answers with.
  facts['http.response.status_code'] = outcome.inputError !== undefined ? 400 : outcome.isError ? 422 : 200;
  if (outcome.inputError !== undefined) facts['madarch.error.code'] = 'INVALID_ARGUMENT';
  const error = errorOf(outcome.answer);
  if (error?.code !== undefined) facts['madarch.error.code'] = error.code;
  if (error?.path !== undefined) facts['madarch.error.path'] = error.path;
  // A search states its coverage and its count: whether the pinned text was searched at all is the first thing a
  // reader of a zero result asks (ALX-3711).
  const coverage = objectOf(data['coverage']);
  if (coverage !== undefined) {
    const graph = stringOf(coverage['graph']);
    const sourceText = stringOf(coverage['sourceText']);
    const excluded = Array.isArray(coverage['excludedReasons']) ? coverage['excludedReasons'].filter((one): one is string => typeof one === 'string') : [];
    if (graph !== undefined) facts['madarch.coverage.graph'] = graph;
    if (sourceText !== undefined) facts['madarch.coverage.sourceText'] = sourceText;
    if (excluded.length > 0) {
      const held = cut(excluded.join(','));
      facts['madarch.coverage.excluded'] = held.text;
      if (held.cut) facts['madarch.coverage.excluded.cut'] = true;
    }
  }
  const total = numberOf(data['total']);
  if (total !== undefined) facts['madarch.hits.total'] = total;
  if (Array.isArray(data['hits'])) facts['madarch.hits.page'] = data['hits'].length;
  if (Array.isArray(data['kinds'])) facts['madarch.kinds'] = data['kinds'].length;
  if (Array.isArray(data['entities'])) facts['madarch.entities.read'] = data['entities'].length;
  // A text read names the entity, the lines it took and the evidence base a citation may use.
  const ref = objectOf(data['ref']);
  const uid = stringOf(ref?.['uid']);
  if (uid !== undefined) facts['madarch.uid'] = uid;
  else {
    const targets = Array.isArray(data['entities']) ? data['entities'].map(entry => objectOf(objectOf(entry)?.['ref'])?.['uid']).filter((one): one is string => typeof one === 'string') : [];
    if (targets.length === 1) facts['madarch.uid'] = targets[0]!;
  }
  const range = objectOf(data['range']);
  const lineStart = numberOf(range?.['lineStart']);
  const lineEnd = numberOf(range?.['lineEnd']);
  if (lineStart !== undefined) facts['madarch.range.start'] = lineStart;
  if (lineEnd !== undefined) facts['madarch.range.end'] = lineEnd;
  const evidence = objectOf(data['evidenceBase']);
  if (evidence !== undefined) {
    const digest = stringOf(evidence['digest']);
    const path = stringOf(evidence['path']);
    const target = stringOf(objectOf(evidence['target'])?.['uid']);
    const commit = stringOf(evidence['commit']);
    if (path !== undefined || digest !== undefined) facts['madarch.evidence.base'] = cut([path, digest].filter((one) => one !== undefined).join('@')).text;
    if (target !== undefined) facts['madarch.evidence.uid'] = target;
    if (commit !== undefined) facts['madarch.evidence.commit'] = cut(commit).text;
  }
  const unavailable = objectOf(data['evidenceUnavailable']);
  const unavailableCode = stringOf(unavailable?.['code']);
  if (unavailableCode !== undefined) facts['madarch.evidence.unavailable'] = unavailableCode;
  // A write stands under one receipt, and its rows say what the writer took and what it left out, with the UID and
  // the place of each: the reader never has to open the graph to read the receipt.
  const receipt = stringOf(answer?.['receipt']);
  if (receipt !== undefined) facts['madarch.receipt'] = cut(receipt).text;
  const items = Array.isArray(answer?.['items']) ? answer['items'] as unknown[] : [];
  const rows: ReceiptRow[] = items.map((entry) => {
    const held = objectOf(entry);
    const index = numberOf(held?.['index']);
    const status = stringOf(held?.['status']);
    const uid = stringOf(held?.['uid']);
    const code = stringOf(held?.['code']);
    return {
      ...(index === undefined ? {} : { index }),
      ...(status === undefined ? {} : { status }),
      ...(uid === undefined ? {} : { uid }),
      ...(code === undefined ? {} : { code }),
      ...(typeof held?.['path'] === 'string' ? { path: held['path'] as string } : {}),
    };
  });
  if (rows.length > 0) {
    const count = (status: string): number => rows.filter(row => row.status === status).length;
    facts['madarch.receipt.rows'] = rows.length;
    facts['madarch.receipt.accepted'] = count('accepted');
    facts['madarch.receipt.duplicate'] = count('duplicate');
    facts['madarch.receipt.held'] = count('held');
    facts['madarch.receipt.rejected'] = count('rejected');
    const uids = rows.flatMap(row => row.uid === undefined ? [] : [row.uid]);
    if (uids.length > 0) facts['madarch.receipt.uids'] = cut(uids.join(',')).text;
    const rejected = rows.filter(row => row.status === 'rejected').map(row => `${String(row.index ?? -1)}:${row.code ?? 'REJECTED'}${row.path === undefined ? '' : `:${row.path}`}`);
    if (rejected.length > 0) {
      const held = cut(rejected.join(';'));
      facts['madarch.receipt.rejected.rows'] = held.text;
      if (held.cut) facts['madarch.receipt.rejected.rows.cut'] = true;
    }
  }
  const dropped = Array.isArray(answer?.['dropped']) ? (answer['dropped'] as unknown[]).length : 0;
  if (dropped > 0) facts['madarch.receipt.dropped'] = dropped;
  // The final marker states what ended the unit, beside its receipt and its counts.
  const requestedStatus = stringOf(answer?.['requestedStatus']);
  const effectiveStatus = stringOf(answer?.['effectiveStatus']);
  if (requestedStatus !== undefined) facts['madarch.end.requested'] = requestedStatus;
  if (effectiveStatus !== undefined) facts['madarch.end.effective'] = effectiveStatus;
  const acceptedCount = numberOf(answer?.['acceptedCount']);
  const rejectedCount = numberOf(answer?.['rejectedCount']);
  if (acceptedCount !== undefined) facts['madarch.receipt.accepted'] = acceptedCount;
  if (rejectedCount !== undefined) facts['madarch.receipt.rejected'] = rejectedCount;
  if (agentPhaseOfTool(tool) === 'unknown') facts['madarch.phase.unmapped'] = true;
  return facts;
}

/** One command's span opened when the command starts, so its duration is the command's own. */
export interface AgentCommandEvent {
  /** The command answered: its span states what it answered, and a refusal is kept for replay. */
  answer(outcome: AgentCommandOutcome): void;
  /** The command threw: the span states the failure as the trace does, and the refusal is kept for replay. */
  failed(error: unknown): void;
}

/**
 * One attempt's phase record: a span per command in the run's trace, and a refusal's argv and standard input in
 * `<stem>.failures/`. The record is evidence and never the work: a span or a file that cannot be written changes
 * nothing of what the agent was answered.
 */
export class AgentPhaseRecorder {
  private lastPhase: AgentPhase = 'unknown';
  private stopReason: AgentStopReason | undefined;
  private closed = false;
  constructor(private readonly options: {
    readonly identity: AgentPhaseIdentity;
    /** The run's store `traces` folder: a refusal's record stands in `<stem>.failures` beside the trace. */
    readonly traces?: string;
    /** The reason the run stops this turn, read when the turn ends. */
    readonly stop?: () => AgentStopReason | undefined;
  }) {}

  /** The command's span, opened now: `fill.agent.command` with the phase and the attempt's identity. */
  begin(call: AgentCommandCall): AgentCommandEvent {
    const identity = this.options.identity;
    const phase = agentPhaseOfTool(call.tool);
    this.lastPhase = phase;
    const attributes: Record<string, AttributeValue> = {
      'madarch.phase': phase,
      'madarch.command': call.command,
      'madarch.tool': call.tool,
      'madarch.run': identity.run,
      'madarch.unit': identity.unit,
      ...(identity.generation === undefined ? {} : { 'madarch.generation': identity.generation }),
      ...(identity.attempt === undefined ? {} : { 'madarch.attempt': identity.attempt }),
      ...(this.stopReason === undefined ? {} : { 'madarch.stop.bound': this.stopReason.bound }),
    };
    const span = startSpan('fill.agent.command', attributes);
    let ended = false;
    const endedCall = (outcome: AgentCommandOutcome): void => {
      if (ended) return;
      ended = true;
      for (const [key, value] of Object.entries(agentCommandFacts(call.tool, outcome))) span.setAttribute(key, value);
      span.setAttribute('madarch.ok', !outcome.isError && outcome.inputError === undefined);
      span.end();
      if (outcome.isError || outcome.inputError !== undefined) this.keepFailure(call, phase, outcome);
    };
    return {
      answer: endedCall,
      failed: (error: unknown) => {
        if (ended) return;
        ended = true;
        span.setAttribute('madarch.ok', false);
        span.setAttribute('madarch.error.code', 'INTERNAL');
        span.setAttribute('madarch.error.message', cut(error instanceof Error ? error.message : String(error)).text);
        span.setStatus({ code: SpanStatusCode.ERROR, message: cut(error instanceof Error ? error.message : String(error)).text });
        span.end();
        this.keepFailure(call, phase, { answer: undefined, isError: true });
      },
    };
  }

  /** The stop the run ended this turn with, written beside the phase the turn stopped in. */
  noteStop(reason: AgentStopReason | undefined): void {
    if (reason !== undefined) this.stopReason = reason;
  }

  /**
   * Ends the record: the turn's stop — its token cap, the breaker, its time, the provider — is written as its own
   * line beside the last phase the turn reached, so a reader finds the stop where the work stopped.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    const reason = this.stopReason ?? this.options.stop?.();
    if (reason === undefined) return;
    const identity = this.options.identity;
    const attributes: Record<string, AttributeValue> = {
      'madarch.phase': this.lastPhase,
      'madarch.stop.bound': reason.bound,
      'madarch.stop': cut(reason.words).text,
      'madarch.run': identity.run,
      'madarch.unit': identity.unit,
      ...(identity.generation === undefined ? {} : { 'madarch.generation': identity.generation }),
      ...(identity.attempt === undefined ? {} : { 'madarch.attempt': identity.attempt }),
    };
    const span = startSpan('fill.agent.stop', attributes);
    span.end();
  }

  /** One refusal's argv and standard input, kept beside the run's trace so the same request answers again. */
  private keepFailure(call: AgentCommandCall, phase: AgentPhase, outcome: AgentCommandOutcome): void {
    const folder = this.options.traces === undefined ? undefined : agentFailureFolder(this.options.traces, this.options.identity.run);
    if (folder === undefined) return;
    const identity = this.options.identity;
    const argv = agentArgvOf(call.command);
    const error = errorOf(outcome.answer);
    const record: AgentFailureRecord = {
      schema: AGENT_FAILURE_SCHEMA,
      at: new Date().toISOString(),
      run: identity.run,
      unit: identity.unit,
      ...(identity.generation === undefined ? {} : { generation: identity.generation }),
      ...(identity.attempt === undefined ? {} : { attempt: identity.attempt }),
      phase,
      command: call.command,
      tool: call.tool,
      ...(argv === undefined ? {} : { argv }),
      stdin: call.stdin,
      status: outcome.inputError !== undefined ? 400 : 422,
      ...(error === undefined ? {} : { error }),
    };
    const text = `${JSON.stringify(record)}\n`;
    withSpanSync('fs.write', { 'file.path': folder }, () => {
      try {
        mkdirSync(folder, { recursive: true });
        const file = join(folder, recordFileName(identity.unit, 'jsonl'));
        appendFileSync(file, text, 'utf8');
        noteSideBytes(folder, Buffer.byteLength(text, 'utf8'));
      } catch {
        // The record is evidence, not the work: a folder that cannot be written fails no command.
      }
    });
  }
}

/** What a run's failure folder reads as: the records, and the files of the folder that were not one. */
export interface AgentFailuresRead {
  readonly failures: readonly AgentFailureRecord[];
  readonly problems: readonly string[];
}

/** What one replay answers: the status and the machine code and path the attempt answered this time. */
export interface AgentReplayResult {
  readonly status: number;
  readonly code?: string;
  readonly path?: string;
  readonly body: unknown;
  /** Whether the refusal answered the same machine code and the same path as the record holds. */
  readonly same: boolean;
}

/** Where a refusal is replayed: a live attempt on a clean snapshot, and the identity that snapshot must hold. */
export interface AgentReplayTarget {
  readonly endpoint: { readonly url: string; readonly token: string };
  readonly identity: AgentPhaseIdentity;
}

/**
 * The refusals one run kept, and their replay. A folder that is not there is a run that refused nothing: no records
 * and no problems.
 */
export class AgentRefusals {
  constructor(private readonly folder: string) {}

  /** The records, in code point order of their unit files and in the order the attempt met them. */
  read(): AgentFailuresRead {
    const folder = this.folder;
    return withSpanSync('agent.failures.read', { 'file.path': folder }, () => {
      let names: string[];
      try { names = readdirSync(folder); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { failures: [], problems: [] };
        return { failures: [], problems: [`${folder}: a run's refusals cannot be read: ${(error as Error).message}`] };
      }
      const failures: AgentFailureRecord[] = [];
      const problems: string[] = [];
      for (const name of names.filter((held) => held.endsWith('.jsonl')).sort(byCodePoint)) {
        const file = join(folder, name);
        let lines: string[];
        try { lines = readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== ''); } catch (error) {
          problems.push(`${file}: ${(error as Error).message}`);
          continue;
        }
        for (const [index, line] of lines.entries()) {
          try {
            const record = JSON.parse(line) as AgentFailureRecord;
            if (record.schema !== AGENT_FAILURE_SCHEMA || typeof record.command !== 'string' || typeof record.stdin !== 'string') {
              throw new Error(`not a ${AGENT_FAILURE_SCHEMA} record`);
            }
            failures.push(record);
          } catch (error) {
            problems.push(`${file}:${String(index + 1)}: ${(error as Error).message}`);
          }
        }
      }
      return { failures, problems };
    });
  }

  /**
   * Answers a recorded refusal again, on a clean snapshot of the same product and under an attempt of the same unit,
   * generation and attempt: the same argv's address and the same standard input, and nothing of a model. The caller
   * starts the attempt on the snapshot (the same product at the same revision) and hands its endpoint here; a target
   * that belongs to another unit is refused rather than answered, since another unit's authority is not the one the
   * refusal stood under.
   */
  async replay(failure: AgentFailureRecord, target: AgentReplayTarget): Promise<AgentReplayResult> {
    const mismatch = identityMismatch(failure, target.identity);
    if (mismatch !== undefined) throw new Error(`${WHERE}: ${mismatch}`);
    const response = await withSpan('fill.agent.replay', { 'madarch.command': failure.command, 'madarch.phase': failure.phase },
      async () => await fetch(new URL(`/${failure.command}`, target.endpoint.url), {
        method: 'POST',
        headers: { authorization: `Bearer ${target.endpoint.token}`, 'content-type': 'application/json' },
        redirect: 'error',
        body: failure.stdin,
      }));
    let body: unknown;
    try { body = await response.json(); } catch { body = undefined; }
    const error = errorOf(body);
    const code = error?.code;
    const path = error?.path;
    return {
      status: response.status,
      ...(code === undefined ? {} : { code }),
      ...(path === undefined ? {} : { path }),
      body,
      same: response.status === failure.status && code === failure.error?.code && path === failure.error?.path,
    };
  }
}

/** Why a recorded refusal cannot be replayed under an identity, when it cannot. */
function identityMismatch(failure: AgentFailureRecord, identity: AgentPhaseIdentity): string | undefined {
  if (failure.run !== identity.run) return `the recorded refusal belongs to run ${JSON.stringify(failure.run)}, not ${JSON.stringify(identity.run)}`;
  if (failure.unit !== identity.unit) return `the recorded refusal belongs to unit ${JSON.stringify(failure.unit)}, not ${JSON.stringify(identity.unit)}`;
  if (failure.generation !== identity.generation) return `the recorded refusal belongs to generation ${String(failure.generation)}, not ${String(identity.generation)}`;
  if (failure.attempt !== identity.attempt) return `the recorded refusal belongs to attempt ${String(failure.attempt)}, not ${String(identity.attempt)}`;
  return undefined;
}
