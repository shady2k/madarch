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
 * `<stem>.plugins/*.log` a plugin's standard error, and a refusal's request stands in its own
 * `<stem>.failures/*.jsonl`.
 *
 * What a refusal keeps, and what it never keeps (ALX-3711's review): the record's fields are its own — the attempt's
 * identity, the command and its route, the real command line the agent typed, the request's size and digest, the
 * machine code and path, the answer's status. Values whose names say they are a secret (a token, a key, a password,
 * a session) are replaced before anything is written, and a request the record keeps is a JSON value it parsed and
 * redacted, never raw bytes it did not read. A request the record does not keep — one above the size it holds, or
 * one that is not one JSON value — is stated by its size and digest, with the reason it is not kept. The folder is
 * `0700` and its files `0600`; a unit's file holds a bounded number of records and bytes, and the file states the
 * cut when it passes either bound.
 *
 * A refusal is kept as the command's route and its (redacted) standard input, so the same request can be answered
 * again against a clean snapshot of the same product (`AgentRefusals.replay`): no model, no prompt, no agent process.
 * The identity a replay runs under is never an argument — the request carries the recorded identity and the clean
 * attempt's own listener checks it against the attempt it serves — and the result is compared with the status, the
 * machine code and the path the record holds.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type AttributeValue } from '@opentelemetry/api';
import { operationPath } from '../operations/http-values.js';
import { byCodePoint } from '../model/order.js';
import { noteSideBytes } from '../obs/retention.js';
import { startSpan, withSpan, withSpanSync } from '../obs/trace.js';
import { agentFailureFolder, recordFileName } from './run-records.js';
import type { UnitBoundStop } from './unit-bound.js';

/** Where this module's own failures stand: its source path, never the path of the file the engine was bundled into. */
const WHERE = 'src/fill/agent-phase.ts';

/** The schema tag of one recorded refusal, so a reader knows what it read. */
export const AGENT_FAILURE_SCHEMA = 'madarch.agent-failure@1';
/** The schema tag of the line a unit's file ends with once it passed the records or bytes it holds. */
export const AGENT_FAILURE_CUT_SCHEMA = 'madarch.agent-failure-cut@1';

/**
 * The phases of one fill attempt, as the audit names them: a `discover` of the schema and the search, a `read` of an
 * entity and its text, a `write` of facts, and the `finish` marker. `unknown` is the phase of a command the
 * vocabulary does not name — a raw graph query, the declaration request — and is written as it is, never guessed.
 */
export const AGENT_PHASES = ['discover', 'read', 'write', 'finish', 'unknown'] as const;
export type AgentPhase = (typeof AGENT_PHASES)[number];

/** The phase each command of a fill attempt belongs to, as the audit's table of discover → read → write states it. */
const PHASE_OF_TOOL: Readonly<Record<string, AgentPhase>> = {
  ls: 'discover',
  show: 'discover',
  grep: 'read',
  cat: 'read',
  graph_overview: 'discover',
  search_entities: 'discover',
  get_entities: 'read',
  read_text: 'read',
  open_question: 'write',
  report_problem: 'write',
  submit: 'write',
  describe: 'unknown',
};

/** The phase of one command of a fill attempt; a name the vocabulary does not hold is `unknown`, never a guess. */
export function agentPhaseOfTool(tool: string): AgentPhase {
  return Object.hasOwn(PHASE_OF_TOOL, tool) ? PHASE_OF_TOOL[tool]! : 'unknown';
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

/** What one command of the attempt was: the address the agent asked, its name, and what the agent sent with it. */
export interface AgentCommandCall {
  /** The route of the command, without the leading slash. */
  readonly command: string;
  /** The command's own name, as the attempt's server names it. */
  readonly tool: string;
  /** The exact standard input the agent sent: kept for a refusal's replay and for no other event. */
  readonly stdin?: string;
  readonly method?: 'GET' | 'POST';
  /**
   * The real command line the agent typed, as the scoped CLI passed it: the record keeps these words and never
   * reconstructs a command from the route. A client that sends none leaves the record without one.
   */
  readonly argv?: readonly string[];
}

/** What the attempt answered one command with: the tool answer, whether it was a refusal, and the status it answered. */
export interface AgentCommandOutcome {
  readonly answer: unknown;
  readonly isError: boolean;
  readonly inputError?: string | undefined;
  /** The HTTP status the attempt answered, as it answered it: 200, 400, 422, or the 500 of its own failure. */
  readonly status?: number;
}

/** One request as the record keeps it: the request itself when it can be answered again, and its size and digest always. */
export interface AgentFailureInput {
  /** The request text kept for a replay, exactly as sent or with secret-named values replaced; absent when none is kept. */
  readonly stdin?: string;
  /** The bytes the agent sent. */
  readonly bytes: number;
  /** The digest of the bytes the agent sent, so a reader states the request even when the record keeps none of it. */
  readonly digest: string;
  /** Whether a value whose name says it is a secret was replaced before the request was kept. */
  readonly redacted: boolean;
  /** Whether the kept text is the request exactly as sent. */
  readonly exact: boolean;
  /** Why the request itself is not kept, when the record keeps none of it. */
  readonly reason?: string;
}

/** One refusal of the attempt, as it is kept for replay: the same route and standard input answer the same code. */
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
  readonly method?: 'GET' | 'POST';
  /** The real command line the agent typed, as the client sent it; absent when it sent none or it was too long to keep. */
  readonly argv?: readonly string[];
  /** Whether a secret-named word of the command line was replaced before the command line was kept. */
  readonly argvRedacted?: true;
  readonly input: AgentFailureInput;
  /** The status the attempt answered, as it answered it. */
  readonly status: number;
  readonly error?: { readonly code?: string; readonly path?: string; readonly message?: string };
}

/** The line one unit's file ends with once it passed the records or the bytes it holds: the record states its cut. */
export interface AgentFailureCut {
  readonly schema: typeof AGENT_FAILURE_CUT_SCHEMA;
  readonly at: string;
  readonly run: string;
  readonly unit: string;
  /** What reached its bound: the number of records the file holds, or the bytes it takes. */
  readonly reason: string;
  readonly records: number;
  readonly bytes: number;
}

/** The characters one text attribute holds before it is cut: a trace line stays a line a person can read. */
const ATTRIBUTE_CHARACTERS = 1_024;
/** The bytes one recorded request may take: a bigger body is stated by size and digest, and kept not at all. */
const MAX_INPUT_CHARACTERS = 16 * 1_024;
/** How many refusals one unit's file holds, and how many bytes it may take, before it states its cut. */
const MAX_FAILURE_RECORDS = 200;
const MAX_FAILURE_BYTES = 1_024 * 1_024;
/** The words one recorded command line may take, and the characters they may take together. */
const MAX_ARGV_ENTRIES = 64;
const MAX_ARGV_CHARACTERS = 4 * 1_024;
/** How deep one request's value is redacted: a value deeper than this is replaced rather than walked. */
const MAX_REDACTION_DEPTH = 32;
/** The words a name says are a secret with: a token, a secret, a password, a key, a credential, a session. */
const SECRET_WORDS: readonly string[] = [
  'token', 'secret', 'passw', 'authoriz', 'credential', 'cookie', 'session', 'bearer', 'apikey', 'privatekey', 'signature',
];
/** The word a redacted value is replaced with, so a kept request stays one JSON value a reader can read. */
const REDACTED = '[redacted]';

/** A name folded to the words it holds: lower case, with the separators a JSON or a flag name uses removed. */
function folded(name: string): string {
  let held = '';
  for (const character of name.toLowerCase()) {
    if (character === '-' || character === '_' || character === '.') continue;
    held += character;
  }
  return held;
}

/** Whether a key or a flag's name says its value is a secret, and so is never written. */
function secretName(name: string): boolean {
  const held = folded(name);
  return SECRET_WORDS.some((word) => held.includes(word));
}

/** A flag written as one word — `--api-key=abc` — and the name it carries before the value. */
function flagName(word: string): string | undefined {
  if (!word.startsWith('-')) return undefined;
  const equal = word.indexOf('=');
  return equal <= 0 ? undefined : word.slice(0, equal);
}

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
  return {
    ...(code === undefined ? {} : { code }),
    ...(path === undefined ? {} : { path }),
    ...(message === undefined ? {} : { message: cut(message).text }),
  };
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
  // The status the agent read beside the answer: the attempt's own answer when it states one, and the facts otherwise.
  facts['http.response.status_code'] = outcome.status ?? (outcome.inputError !== undefined ? 400 : outcome.isError ? 422 : 200);
  if (outcome.inputError !== undefined) facts['madarch.error.code'] = 'INVALID_ARGUMENT';
  const error = errorOf(outcome.answer);
  if (error?.code !== undefined) facts['madarch.error.code'] = error.code;
  if (tool !== 'submit' && error?.path !== undefined) facts['madarch.error.path'] = error.path;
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
  if (Array.isArray(data['files'])) {
    facts['madarch.files.read'] = data['files'].length;
    const ranges = data['files'].map(file => {
      const entry = objectOf(file);
      return [entry?.['path'], entry?.['first'], entry?.['last']].join(':');
    });
    if (ranges.length > 0) facts['madarch.files.ranges'] = cut(ranges.join(',')).text;
  }
  if (typeof answer?.['diagnostic'] === 'string') facts['madarch.read.truncated'] = true;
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
  const writeAnswer = objectOf(answer?.['data']) ?? answer;
  const receipt = stringOf(writeAnswer?.['receipt']);
  if (receipt !== undefined) facts['madarch.receipt'] = cut(receipt).text;
  const items = Array.isArray(writeAnswer?.['items']) ? writeAnswer['items'] as unknown[] : [];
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
  const dropped = Array.isArray(writeAnswer?.['dropped']) ? (writeAnswer['dropped'] as unknown[]).length : 0;
  if (dropped > 0) facts['madarch.receipt.dropped'] = dropped;
  // The final marker states what ended the unit, beside its receipt and its counts.
  const requestedStatus = stringOf(writeAnswer?.['requestedStatus']);
  const effectiveStatus = stringOf(writeAnswer?.['effectiveStatus']);
  if (requestedStatus !== undefined) facts['madarch.end.requested'] = requestedStatus;
  if (effectiveStatus !== undefined) facts['madarch.end.effective'] = effectiveStatus;
  const acceptedCount = numberOf(writeAnswer?.['acceptedCount']);
  const rejectedCount = numberOf(writeAnswer?.['rejectedCount']);
  if (acceptedCount !== undefined) facts['madarch.receipt.accepted'] = acceptedCount;
  if (rejectedCount !== undefined) facts['madarch.receipt.rejected'] = rejectedCount;
  if (agentPhaseOfTool(tool) === 'unknown') facts['madarch.phase.unmapped'] = true;
  return facts;
}

/**
 * The request a refusal keeps, under the record's own contract: its size and digest always, the request itself only
 * when it is one JSON value small enough to hold, and then with every secret-named value replaced. A request that is
 * not kept is stated with the reason it is not.
 */
export function keptInput(stdin: string): AgentFailureInput {
  const bytes = Buffer.byteLength(stdin, 'utf8');
  const digest = createHash('sha256').update(stdin, 'utf8').digest('hex');
  const notKept = (reason: string): AgentFailureInput => ({ bytes, digest, redacted: false, exact: false, reason });
  if (bytes > MAX_INPUT_CHARACTERS) {
    return notKept(`the request took ${String(bytes)} bytes, more than the ${String(MAX_INPUT_CHARACTERS)} this record keeps`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdin) as unknown;
  } catch {
    return notKept('the request was not one JSON value, so the record keeps none of it');
  }
  const held = redact(parsed);
  if (!held.redacted) return { stdin, bytes, digest, redacted: false, exact: true };
  const text = JSON.stringify(held.value);
  if (Buffer.byteLength(text, 'utf8') > MAX_INPUT_CHARACTERS) {
    return { ...notKept(`the request took ${String(bytes)} bytes, more than the ${String(MAX_INPUT_CHARACTERS)} this record keeps`), redacted: true };
  }
  return { stdin: text, bytes, digest, redacted: true, exact: false };
}

function keptRequest(call: AgentCommandCall): AgentFailureInput {
  const input = call.stdin;
  if (input === undefined) return { ...keptInput(''), reason: 'The route parameters were withheld.' };
  if (call.method !== 'GET') return keptInput(input);
  // Keep the exact query, including ordering and repeated values. Secret-named query values are withheld together.
  if ([...new URLSearchParams(input).keys()].some(secretName)) {
    return { ...keptInput(input), redacted: true, reason: 'The query contains a secret-named parameter.' };
  }
  return keptInput(JSON.stringify(input));
}

/**
 * The command line a refusal keeps: the real words the agent typed, with a secret-named value replaced, or the reason
 * the line is not kept at all. A line that is not kept is never reconstructed from the route.
 */
export function keptArgv(argv: readonly string[]): { argv?: readonly string[]; redacted: boolean; reason?: string } {
  if (argv.length > MAX_ARGV_ENTRIES) {
    return { redacted: false, reason: `the command line took ${String(argv.length)} words, more than the ${String(MAX_ARGV_ENTRIES)} this record keeps` };
  }
  let redacted = false;
  const kept: string[] = [];
  for (const [index, word] of argv.entries()) {
    const assigned = flagName(word);
    if (assigned !== undefined && secretName(assigned)) {
      kept.push(`${assigned}=${REDACTED}`);
      redacted = true;
      continue;
    }
    const previous = argv[index - 1];
    if (previous !== undefined && previous.startsWith('-') && !previous.includes('=') && secretName(previous)) {
      kept.push(REDACTED);
      redacted = true;
      continue;
    }
    if (word.length > MAX_ARGV_CHARACTERS) return { redacted, reason: 'a word of the command line was longer than this record keeps' };
    kept.push(word);
  }
  if (kept.join(' ').length > MAX_ARGV_CHARACTERS) return { redacted, reason: 'the command line was longer than this record keeps' };
  return { argv: kept, redacted };
}

/** A value whose secret-named fields are replaced, and whether any was. */
interface RedactedValue {
  readonly value: unknown;
  readonly redacted: boolean;
}

/** Replaces every value whose name says it is a secret, at every depth of one request. */
function redact(value: unknown, depth = 0): RedactedValue {
  if (depth > MAX_REDACTION_DEPTH) return { value: REDACTED, redacted: true };
  if (Array.isArray(value)) {
    let redacted = false;
    const items = value.map((entry) => {
      const held = redact(entry, depth + 1);
      redacted ||= held.redacted;
      return held.value;
    });
    return { value: items, redacted };
  }
  const object = objectOf(value);
  if (object === undefined) return { value, redacted: false };
  let redacted = false;
  const kept: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(object)) {
    if (secretName(key)) {
      kept[key] = REDACTED;
      redacted = true;
      continue;
    }
    const held = redact(entry, depth + 1);
    redacted ||= held.redacted;
    kept[key] = held.value;
  }
  return { value: kept, redacted };
}

/** One command's span opened when the command starts, so its duration is the command's own. */
export interface AgentCommandEvent {
  /** The command answered: its span states what it answered, and a refusal is kept for replay. */
  answer(outcome: AgentCommandOutcome): void;
}

/** What one unit's refusal file holds so far, as this process keeps it between two writes. */
interface FailureFileState {
  records: number;
  bytes: number;
  cut: boolean;
}

/**
 * One attempt's phase record: a span per command in the run's trace, and a refusal's request in `<stem>.failures/`.
 * The record is evidence and never the work: a span or a file that cannot be written changes nothing of what the
 * agent was answered.
 */
export class AgentPhaseRecorder {
  private lastPhase: AgentPhase = 'unknown';
  private stopReason: AgentStopReason | undefined;
  private closed = false;
  private readonly failureFiles = new Map<string, FailureFileState>();
  private readonly preparedFolders = new Set<string>();
  constructor(private readonly options: {
    readonly identity: AgentPhaseIdentity;
    /** The run's store `traces` folder: a refusal's record stands in `<stem>.failures` beside the trace. */
    readonly traces?: string;
    /** The reason the run stops this turn, read when the turn ends. */
    readonly stop?: () => AgentStopReason | undefined;
  }) {}

  /** The attempt this record stands for: the listener it belongs to states the same identity to a replay. */
  get identity(): AgentPhaseIdentity {
    return this.options.identity;
  }

  /** The command's span, opened now: `fill.agent.command` with the phase and the attempt's identity. */
  begin(call: AgentCommandCall): AgentCommandEvent {
    const identity = this.options.identity;
    const phase = agentPhaseOfTool(call.tool);
    const argv = call.tool === 'submit' || call.argv === undefined ? undefined : keptArgv(call.argv);
    this.lastPhase = phase;
    const attributes: Record<string, AttributeValue> = {
      'madarch.phase': phase,
      'madarch.command': call.command,
      'madarch.tool': call.tool,
      'madarch.run': identity.run,
      'madarch.unit': identity.unit,
      ...(identity.generation === undefined ? {} : { 'madarch.generation': identity.generation }),
      ...(identity.attempt === undefined ? {} : { 'madarch.attempt': identity.attempt }),
      ...(argv?.argv === undefined ? {} : { 'madarch.argv': cut(argv.argv.join(' ')).text }),
      ...(argv?.redacted === true ? { 'madarch.argv.redacted': true } : {}),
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
      if (outcome.isError || outcome.inputError !== undefined) this.keepFailure(call, phase, outcome, argv);
    };
    return { answer: endedCall };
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

  /** One refusal's route and request, kept beside the run's trace so the same request answers again. */
  private keepFailure(call: AgentCommandCall, phase: AgentPhase, outcome: AgentCommandOutcome, argv: ReturnType<typeof keptArgv> | undefined): void {
    const folder = this.options.traces === undefined ? undefined : agentFailureFolder(this.options.traces, this.options.identity.run);
    if (folder === undefined) return;
    const identity = this.options.identity;
    const file = join(folder, recordFileName(identity.unit, 'jsonl'));
    try {
      this.prepareFolder(folder);
    } catch {
      // The record is evidence, not the work: a folder that cannot be written fails no command.
      return;
    }
    const state = this.failureState(file);
    if (state.cut) return;
    const error = errorOf(outcome.answer);
    const submit = call.tool === 'submit';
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
      ...(argv?.argv === undefined ? {} : { argv: argv.argv }),
      ...(argv?.redacted === true ? { argvRedacted: true as const } : {}),
      ...(call.method === undefined ? {} : { method: call.method }),
      input: submit ? { ...keptInput(''), reason: 'Submission content is omitted from failure records.' } : keptRequest(call),
      status: outcome.status ?? (outcome.inputError !== undefined ? 400 : 422),
      ...(error === undefined ? {} : { error: submit ? { code: error.code } : error }),
    };
    const text = `${JSON.stringify(record)}\n`;
    const bytes = Buffer.byteLength(text, 'utf8');
    if (state.records >= MAX_FAILURE_RECORDS || state.bytes + bytes > MAX_FAILURE_BYTES) {
      // The bound the file holds is stated in the file itself: a reader is never shown less than the record holds
      // without being told (ALX-3711's review).
      const reason = state.records >= MAX_FAILURE_RECORDS
        ? `the file holds the ${String(MAX_FAILURE_RECORDS)} records it keeps`
        : `the file takes the ${String(MAX_FAILURE_BYTES)} bytes it keeps`;
      const mark: AgentFailureCut = {
        schema: AGENT_FAILURE_CUT_SCHEMA, at: new Date().toISOString(), run: identity.run, unit: identity.unit,
        reason, records: state.records, bytes: state.bytes,
      };
      this.append(folder, file, `${JSON.stringify(mark)}\n`);
      state.cut = true;
      return;
    }
    if (this.append(folder, file, text)) {
      state.records += 1;
      state.bytes += bytes;
    }
  }

  /** Creates the folder at `0700` and tightens one that already stands, once per process. */
  private prepareFolder(folder: string): void {
    if (this.preparedFolders.has(folder)) return;
    withSpanSync('fs.mkdir', { 'file.path': folder }, () => {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      try {
        chmodSync(folder, 0o700);
      } catch {
        // A folder the process cannot tighten still takes the record; the file itself is written `0600`.
      }
    });
    this.preparedFolders.add(folder);
  }

  /** What one unit's file holds now: read once, and kept as this process writes. */
  private failureState(file: string): FailureFileState {
    const cached = this.failureFiles.get(file);
    if (cached !== undefined) return cached;
    const state = withSpanSync('fs.stat', { 'file.path': file }, (): FailureFileState => {
      try {
        const bytes = statSync(file).size;
        if (bytes > MAX_FAILURE_BYTES) return { records: MAX_FAILURE_RECORDS, bytes, cut: false };
        const text = readFileSync(file, 'utf8');
        return {
          records: text.split('\n').filter((line) => line.trim() !== '').length,
          bytes,
          cut: text.includes(AGENT_FAILURE_CUT_SCHEMA),
        };
      } catch {
        // A file that is not there holds nothing: the first refusal makes it.
        return { records: 0, bytes: 0, cut: false };
      }
    });
    this.failureFiles.set(file, state);
    return state;
  }

  /** Appends one line at `0600`, weighs it beside the trace, and says whether it landed. */
  private append(folder: string, file: string, text: string): boolean {
    const bytes = Buffer.byteLength(text, 'utf8');
    return withSpanSync('fs.write', { 'file.path': folder }, () => {
      try {
        appendFileSync(file, text, { encoding: 'utf8', mode: 0o600 });
        chmodSync(file, 0o600);
        noteSideBytes(folder, bytes);
        return true;
      } catch {
        // The record is evidence, not the work.
        return false;
      }
    });
  }
}

/** What a run's failure folder reads as: the records, the cuts that state a file's bound, and the files that were none. */
export interface AgentFailuresRead {
  readonly failures: readonly AgentFailureRecord[];
  readonly cuts: readonly AgentFailureCut[];
  readonly problems: readonly string[];
}

/** What one replay answers: the status and the machine code and path the attempt answered this time. */
export interface AgentReplayResult {
  readonly status: number;
  readonly code?: string;
  readonly path?: string;
  readonly body: unknown;
  /** Whether the replayed request was the one the agent sent, rather than the redacted text the record keeps. */
  readonly exact: boolean;
  /** Whether the refusal answered the same status, the same machine code and the same path as the record holds. */
  readonly same: boolean;
}

/** Where a refusal is replayed: a live attempt on a clean snapshot, which checks the identity the request names. */
export interface AgentReplayEndpoint {
  readonly url: string;
  readonly token: string;
}

/** What one replay's request names as the attempt it belongs to, so the clean attempt can check it against its own. */
export function attemptHeader(identity: AgentPhaseIdentity): string {
  return Buffer.from(JSON.stringify({
    run: identity.run,
    unit: identity.unit,
    ...(identity.generation === undefined ? {} : { generation: identity.generation }),
    ...(identity.attempt === undefined ? {} : { attempt: identity.attempt }),
  }), 'utf8').toString('base64url');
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
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { failures: [], cuts: [], problems: [] };
        return { failures: [], cuts: [], problems: [`${folder}: a run's refusals cannot be read: ${(error as Error).message}`] };
      }
      const failures: AgentFailureRecord[] = [];
      const cuts: AgentFailureCut[] = [];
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
            const record = JSON.parse(line) as Record<string, unknown>;
            if (record['schema'] === AGENT_FAILURE_CUT_SCHEMA) {
              if (typeof record['reason'] !== 'string') throw new Error(`not a ${AGENT_FAILURE_CUT_SCHEMA} line`);
              cuts.push(record as unknown as AgentFailureCut);
              continue;
            }
            const input = objectOf(record['input']);
            if (record['schema'] !== AGENT_FAILURE_SCHEMA || typeof record['command'] !== 'string' ||
              input === undefined || typeof input['digest'] !== 'string') {
              throw new Error(`not a ${AGENT_FAILURE_SCHEMA} record`);
            }
            failures.push(record as unknown as AgentFailureRecord);
          } catch (error) {
            problems.push(`${file}:${String(index + 1)}: ${(error as Error).message}`);
          }
        }
      }
      return { failures, cuts, problems };
    });
  }

  /**
   * Answers a recorded refusal again, on a clean snapshot of the same product: the same route and the request the
   * record kept, and nothing of a model. The identity is never an argument here — the request names the attempt the
   * refusal ran under, and the clean attempt's own listener refuses a request that names another attempt — so a
   * replay cannot borrow another unit's authority.
   */
  async replay(failure: AgentFailureRecord, endpoint: AgentReplayEndpoint): Promise<AgentReplayResult> {
    if (failure.input.stdin === undefined) {
      throw new Error(`${WHERE}: the recorded refusal keeps no request to answer: ${failure.input.reason ?? 'the request was not kept'}`);
    }
    const origin = new URL(endpoint.url);
    const identity = { run: failure.run, unit: failure.unit };
    const route = operationPath(failure.command, name => {
      const value = identity[name as keyof typeof identity];
      if (!Object.hasOwn(identity, name) || !value || value === '.' || value === '..') {
        throw new Error(`${WHERE}: the recorded route names an invalid attempt parameter.`);
      }
      return encodeURIComponent(value);
    });
    const url = new URL(`/${route}`, origin);
    if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.username || origin.password ||
      url.origin !== origin.origin || !url.pathname.startsWith('/api/')) {
      throw new Error(`${WHERE}: replay requires a valid route on the loopback listener.`);
    }
    const method = failure.method ?? 'POST';
    if (method === 'GET') {
      const query: unknown = JSON.parse(failure.input.stdin);
      if (typeof query !== 'string') throw new Error(`${WHERE}: the recorded query is not a string.`);
      url.search = query;
    }
    const response = await withSpan('fill.agent.replay', { 'madarch.command': failure.command, 'madarch.phase': failure.phase },
      async () => await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${endpoint.token}`,
          ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
          ...(failure.argv === undefined ? {} : { 'x-madarch-argv': Buffer.from(JSON.stringify(failure.argv), 'utf8').toString('base64url') }),
          'x-madarch-attempt': attemptHeader({
            run: failure.run, unit: failure.unit,
            ...(failure.generation === undefined ? {} : { generation: failure.generation }),
            ...(failure.attempt === undefined ? {} : { attempt: failure.attempt }),
          }),
        },
        redirect: 'error',
        ...(method === 'GET' ? {} : { body: failure.input.stdin }),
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
      exact: failure.input.exact,
      same: response.status === failure.status && code === failure.error?.code && path === failure.error?.path,
    };
  }
}
