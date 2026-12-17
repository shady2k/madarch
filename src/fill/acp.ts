import { fillAgentLaunch } from '../plugin/agent-sandbox.js';
import { versionForDiagnostic } from '../plugin/agent-version.js';
/**
 * The client madarch drives a coding agent with, over the Agent Client
 * Protocol (decision 0026): madarch starts one agent process, initializes the
 * connection once, creates one session per unit, sends one prompt, follows the streamed updates, and can
 * cancel the turn, and ends a turn itself when the caller's own bound passes
 * without an answer from the agent (decision 0026's ten minutes,
 * madarch-tzte.38). The protocol's schema and its JSON-RPC framing come from
 * the official TypeScript library (`@agentclientprotocol/sdk`), which the
 * compiled binary ships too: the library reaches the wire through web streams
 * over the child's stdio, and both `bun run` and `bun build --compile` were
 * checked with it (its peer dependency `zod` is installed with it).
 *
 * Three things stay this module's own rather than the library's:
 *
 * - By default the unit's agent reads code only through its Graph CLI, so
 *   the client advertises no file system capacities and no terminal. A host
 *   can opt into file callbacks and owns their authorization; without them
 *   file calls fail. Only a confined fill may approve its own shell execution.
 * - A session's token accounting is the agent's own report, kept as reported
 *   and never invented. The protocol's published v1 schema, read on 2026-10-18,
 *   has no `usage` on the `session/prompt` response at all; the library's
 *   generated schema carries it as an unstable field, and its inner
 *   fields speak of totals across all turns while the response field speaks
 *   of this turn. Madarch therefore keeps the latest report as the session's
 *   figure, says "not reported" for a session whose agent reports none, and
 *   never adds reports that may already be cumulative. The context window an
 *   agent reports in `usage_update` is kept beside it, since that is what a
 *   unit's 70% and 80% limits are read from (decision 0026).
 * - Every failure names what failed and where: the ACP method, the agent id,
 *   the program resolved to its full path, the folder it runs in, and the end
 *   of the agent's standard error.
 * - A turn ends when the caller says so. An aborted `prompt` signal sends
 *   `session/cancel` and resolves the turn as cancelled without waiting for the
 *   agent: a turn that sends nothing and never answers is bounded by the
 *   caller's clock and not by the agent's willingness to read a cancel
 *   (madarch-tzte.38).
 */
import { withSpan, withSpanSync } from '../obs/trace.js';
import { log } from '../obs/log.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants as fsConstants, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';
import { acpCommandDiagnostics, redactAcpText, type AcpCommandDiagnostic } from './acp-command-diagnostic.js';
import { runningVersion } from '../product/version.js';

/** The agent program as this machine spells it, and the id reports name it by. */
export interface AcpAgentSpec {
  /** A stable id the wizard and the probe report by, such as `omp`. */
  id: string;
  /** The program to start: a name on PATH, or a full path. */
  command: string;
  /** Where catalogue resolution found the executable. */
  foundIn?: 'madarch' | 'path';
  args?: readonly string[];
  /** Accounting of the adapter's optional prompt response usage. */
  usageAccounting?: AcpUsageAccounting;
  /** Extra environment for the child, merged over this process's. */
  env?: Readonly<Record<string, string>>;
  /** Host-selected authentication inputs for a confined fill. */
  fillAccess?: { readonly environment: readonly string[]; readonly homePaths: readonly string[] };
  /** Null identifies a production launch that has no verified fill profile. */
  fillProfile?: AcpFillProfile | null;
}

export interface AcpFillProfile {
  readonly platform: NodeJS.Platform;
  readonly version: string;
  readonly dependency?: { readonly entry: string; readonly packageFile: string; readonly version: string };
  readonly mode?: { readonly id: string; readonly value: string; readonly select?: true };
  /** Older Claude ACP permission requests omit kind after announcing it in the same call. */
  readonly permissionKindFromCall?: true;
  readonly environment?: (env: Readonly<Record<string, string>>) => Readonly<Record<string, string>>;
}

/** How madarch names an update the agent streamed. */
type AcpUpdateKind = 'message' | 'thought' | 'tool-call' | 'tool-call-update' | 'plan' | 'usage' | 'mode' | 'commands' | 'config' | 'user-message' | 'other';

/** One `session/update`, normalized; the protocol's own object is kept as received. */
export interface AcpUpdate {
  /** The session that sent this update; present on updates received from the connection. */
  sessionId?: string;
  /** Which kind of update this is, as madarch names the kinds. */
  kind: AcpUpdateKind;
  /** The protocol's own `sessionUpdate` tag, unchanged. */
  sessionUpdate: string;
  at: string;
  /** The text of a message or thought chunk. */
  text?: string;
  /** Identifies one tool call across its creation and its updates. */
  toolCallId?: string;
  diagnostic?: AcpCommandDiagnostic;
  title?: string;
  status?: string;
  /** The protocol's `kind` of a tool call: read, edit, execute and the rest. */
  toolKind?: string;
  /** Tokens the agent says are in the session's context, from a `usage_update`. */
  contextUsed?: number;
  /** The context window the agent names, from a `usage_update`. */
  contextSize?: number;
  /** The agent's cumulative cost, from a `usage_update`. */
  cost?: { amount: number; currency: string };
  raw: unknown;
}

/**
 * The model one session runs as, as three separate answers rather than one: what madarch asked for, what the agent's
 * current options say, and what the agent named in the protocol's earlier form. A spend is attributed to the agent's own
 * answer and never to the caller's request: a request the agent did not confirm is not the model that ran.
 */
export interface AcpModelState {
  /** What madarch asked for: a preference, a `setConfigOption` or a `setModel`, as sent and before the agent's answer. */
  readonly requested: string | null;
  /** The model the agent's current options name now (`configOptions` or the earlier `models.current`), or null. */
  readonly confirmed: string | null;
  /** The model the protocol's earlier `models.currentModelId` form named, or null when the agent named none. */
  readonly reported: string | null;
  /**
   * The model the session runs as, as the agent itself answers it: the current option first, and the earlier form only
   * when the current options are unavailable. A caller's request never signs a spend, so it is never this value.
   */
  readonly effective: string | null;
}

export interface AcpUsageAccounting {
  readonly tokens: 'delta' | 'cumulative';
  /** Some adapters include cache buckets in inputTokens; the meter keeps mutually exclusive buckets. */
  readonly cacheInInput?: 'read' | 'write' | 'both';
}

/** A usage report, as the agent gave it: the adapter's equivalent of the tokens a turn spent (see the meter). */
export interface AcpUsageReport {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  thoughtTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
}

/**
 * A session's token accounting: the agent's latest report, or the fact that it
 * reported none. The figures are the last report's own — madarch never adds
 * reports together, because the protocol does not say whether they cumulate.
 */
interface AcpSessionUsage extends AcpUsageReport {
  /** Whether the agent reported token usage at all for this session. */
  reported: boolean;
  /** How many prompt turns this session has run. */
  turns: number;
  /** How many of those turns carried a usage report. */
  reports: number;
  /** The last `usage_update`: tokens in the context window, and the window's size. */
  context?: { used: number; size: number };
}

/** What one prompt turn ended with. */
export interface AcpPromptResult {
  /** The protocol's stop reason: `end_turn`, `cancelled`, `max_tokens` and the rest. */
  stopReason: string;
  /** The assistant's message text, in the order its chunks arrived. */
  text: string;
  /** The turn's own usage report, when the agent gave one. */
  usage?: AcpUsageReport;
  /** The prompt's protocol response can still arrive after local cancellation. */
  usageAfterCancel?: Promise<AcpUsageReport | undefined>;
  /** Every update the turn streamed, in order. */
  updates: AcpUpdate[];
}

/** One ACP session: one unit's conversation with the agent. */
export interface AcpSession {
  readonly sessionId: string;
  /** Whether session/load replayed a user message for this conversation. */
  readonly replayedPrompt?: boolean;
  /** The mode state `session/new` returned, when it returned one. */
  readonly modes: unknown;
  /** The options the agent says the session has (`configOptions` of `session/new`): the model, the reasoning level, the mode. Empty when it reports none. */
  readonly configOptions: readonly AcpConfigOption[];
  /** The model list some agents report beside the options (`models` of `session/new`, the protocol's earlier form); null when it reports none. */
  readonly models: { readonly current: string | null; readonly available: readonly { id: string; name: string; description?: string }[] } | null;
  /**
   * The model the session runs as, as the agent answers it — `modelState().effective`. Kept as the one word the meter,
   * the exchange and the run's spans use, so all three sign a spend with the same answer.
   */
  readonly model: string | null;
  /** The same answer split into requested, confirmed and provider-reported, as of this moment. */
  modelState(): AcpModelState;
  /** Sets one of the session's options to one of the values the agent offered (`session/set_config_option`); the agent's refusal is raised with its words. */
  setConfigOption(configId: string, value: string): Promise<void>;
  /** Sets the session's model by the earlier form (`session/set_model`). */
  setModel(modelId: string): Promise<void>;
  /**
   * Send one prompt turn and wait for its stop reason; `onUpdate` sees each update as it arrives. An aborted
   * `signal` ends the turn as cancelled: madarch sends `session/cancel` and stops waiting for the agent, so a turn
   * the agent never answers is bounded by the caller's own clock (decision 0026's ten minutes, madarch-tzte.38).
   */
  prompt(text: string, options?: { onUpdate?: (update: AcpUpdate) => void; signal?: AbortSignal }): Promise<AcpPromptResult>;
  /** Send `session/cancel`; the prompt in flight then ends with `stopReason: "cancelled"`. */
  cancel(): Promise<void>;
  /** This session's token accounting, as reported. */
  usage(): AcpSessionUsage;
  /** Whether a prompt is in flight right now. */
  running(): boolean;
}

/** One option of a session that has values to choose from, as the agent reported it. */
interface AcpConfigOption {
  readonly id: string;
  readonly name: string;
  /** The agent's own category: `model`, `thought_level`, `mode`, or a custom one. */
  readonly category: string | null;
  readonly current: string | null;
  readonly values: readonly { readonly value: string; readonly name: string; readonly description?: string }[];
}

/** The select options of a `configOptions` answer; boolean options and anything unreadable are left out. */
export function readConfigOptions(raw: unknown): AcpConfigOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AcpConfigOption[] = [];
  for (const entry of raw as unknown[]) {
    const option = entry as { id?: unknown; name?: unknown; category?: unknown; type?: unknown; currentValue?: unknown; options?: unknown } | null;
    if (option === null || typeof option !== 'object' || typeof option.id !== 'string' || typeof option.name !== 'string' || option.type !== 'select' || !Array.isArray(option.options)) continue;
    const values: { value: string; name: string; description?: string }[] = [];
    const take = (item: unknown): void => {
      const value = item as { value?: unknown; name?: unknown; description?: unknown; options?: unknown } | null;
      if (value === null || typeof value !== 'object') return;
      if (Array.isArray(value.options)) { for (const inner of value.options) take(inner); return; }
      if (typeof value.value === 'string' && typeof value.name === 'string') values.push({ value: value.value, name: value.name, ...(typeof value.description === 'string' && value.description !== '' ? { description: value.description } : {}) });
    };
    for (const item of option.options) take(item);
    out.push({ id: option.id, name: option.name, category: typeof option.category === 'string' ? option.category : null, current: typeof option.currentValue === 'string' ? option.currentValue : null, values });
  }
  return out;
}

function readModels(raw: unknown): AcpSession['models'] {
  const state = raw as { currentModelId?: unknown; availableModels?: unknown } | null | undefined;
  if (state === null || state === undefined || typeof state !== 'object' || !Array.isArray(state.availableModels)) return null;
  const available: { id: string; name: string; description?: string }[] = [];
  for (const entry of state.availableModels as unknown[]) {
    const model = entry as { modelId?: unknown; name?: unknown; description?: unknown } | null;
    if (model !== null && typeof model === 'object' && typeof model.modelId === 'string') available.push({ id: model.modelId, name: typeof model.name === 'string' ? model.name : model.modelId, ...(typeof model.description === 'string' && model.description !== '' ? { description: model.description } : {}) });
  }
  return { current: typeof state.currentModelId === 'string' ? state.currentModelId : null, available };
}

/** What the agent answered to `initialize`. */
interface AcpInitializeResult {
  protocolVersion: number;
  agentInfo?: { name?: string; title?: string; version?: string };
  agentCapabilities: Record<string, unknown>;
  authMethods: readonly { id: string; name?: string; description?: string }[];
}

/** A started, initialized agent process, from which sessions are created. */
export interface AcpConnection {
  readonly spec: AcpAgentSpec;
  /** The program as this machine resolved it, for reports and errors. */
  readonly executable: string;
  /** Initialize the connection; the protocol allows it once, before any session. */
  initialize(): Promise<AcpInitializeResult>;
  /** Create a session, handing the agent the Graph CLIs that carry the unit's tools. */
  newSession(options: AcpSessionOptions): Promise<AcpSession>;
  /** Reload an existing conversation when the initialized agent advertises loadSession. */
  loadSession?(sessionId: string, options: AcpSessionOptions): Promise<AcpSession>;
  /** The last bytes the agent wrote on standard error, bounded. */
  stderr(): string;
  /** Stop the agent process and close the connection; safe to call twice. */
  close(): Promise<void>;
  /** Resolves when the connection closed, for whatever reason. */
  readonly closed: Promise<void>;
}

type AcpSessionOptions = { readonly cwd: string };

export interface AcpRefusal {
  /** The protocol method, like `fs/read_text_file`. */
  method: string;
  sessionId: string | null;
  /** The request's parameters as received. */
  params: unknown;
  /** What the agent is answered, in words. */
  message: string;
}

/** A host-supervised ACP process. Its owner supplies confinement and stops its whole tree. */
export interface AcpTransport {
  readonly input: WritableStream<Uint8Array>;
  readonly output: ReadableStream<Uint8Array>;
  stderr(): string;
  readonly exited: Promise<void>;
  close(): Promise<void>;
}

/** Options for connecting to one agent. */
export interface ConnectAcpOptions {
  /** Use a host-supervised transport instead of spawning. The agent command names its executable for diagnostics. */
  transport?: AcpTransport;
  /** The folder the agent runs in; made absolute before it is sent. */
  cwd: string;
  /** Environment values for the child. */
  env?: Readonly<Record<string, string>>;
  /** Starts the child with env exactly as supplied rather than merging parent variables. */
  exactEnv?: boolean;
  /** Confine the agent that owns the live fill endpoint. */
  fillSandbox?: boolean;
  /** How long `initialize` may take, in milliseconds. */
  timeoutMs?: number;
  /** How long `session/new` may take, in milliseconds: the agent prepares the session there. */
  sessionTimeoutMs?: number;
  /** Receives every update of every session, for progress; a session's own handler runs as well. */
  onUpdate?: (update: AcpUpdate) => void;
  /** Optional host file operations. Without a handler its capability stays off and calls are refused. The host owns path and session authorization. */
  files?: {
    readTextFile?: (params: acp.ReadTextFileRequest) => Promise<acp.ReadTextFileResponse>;
    writeTextFile?: (params: acp.WriteTextFileRequest) => Promise<acp.WriteTextFileResponse | void>;
  };
  /** Told of every request of the agent that madarch refuses: a file or terminal request, a permission request. */
  onRefused?: (refusal: AcpRefusal) => void;
}

/** A failure of this module; its message names what failed and where. */
export class AcpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AcpError';
  }
}

export class AcpConnectionLost extends AcpError {}
export class AcpRateLimit extends AcpError {
  constructor(message: string, readonly retryAfterMs: number | null) { super(message); }
}

/** A deterministic refusal of the verified fill profile. */
export class AcpFillProfileRefusal extends AcpError {}

/** A session startup failure with an adapter diagnostic suitable for the run record. */
export class AcpSessionOpenError extends AcpError {
  constructor(message: string, readonly diagnostic: string) { super(message); }
}

const DEFAULT_TIMEOUT_MS = 30_000;
/** A session may start the unit's Graph CLIs before it answers, so it gets longer than `initialize`. */
const DEFAULT_SESSION_TIMEOUT_MS = 120_000;
/** The protocol's own error codes madarch acts on, from the v1 schema's `ErrorCode`. */
const REQUEST_CANCELLED = -32800;
const AUTHENTICATION_REQUIRED = -32000;
/** How much of the agent's standard error is kept for the failure that names it. */
const STDERR_LIMIT = 4_096;
/** How long the agent has to end after SIGTERM before SIGKILL, in milliseconds. */
const KILL_GRACE_MS = 2_000;
/** The cancelled prompt can still settle and report usage during this interval. */
const CANCEL_GRACE_MS = 1_000;

/**
 * The full path a program resolves to on this machine, or `undefined` when
 * there is none. Something that is executable but is not a file — a folder
 * that happens to carry the name, say — is no program and is refused here
 * rather than failing at the spawn.
 */
export function resolveExecutable(command: string, pathValue = process.env.PATH ?? ''): string | undefined {
  return withSpanSync('process.resolve', { 'process.command': command, 'process.search.entries': pathValue.split(delimiter).length }, () => {
    const runs = (path: string): boolean => {
      try {
        accessSync(path, fsConstants.X_OK);
        return statSync(path).isFile();
      } catch {
        return false;
      }
    };
    if (command.includes('/')) return runs(command) ? resolve(command) : undefined;
    for (const folder of pathValue.split(delimiter)) {
      if (!folder) continue;
      const candidate = resolve(folder, command);
      if (runs(candidate)) return candidate;
    }
    return undefined;
  });
}

/**
 * Normalize one `session/update` payload. A variant the protocol defines but
 * madarch does not name — `notice`, `compaction_update`, a session's metadata —
 * is kept as `other` with its raw object rather than dropped, so a newer
 * agent's update stays visible to a reader. A variant outside the protocol's
 * own schema never reaches here: the library refuses it before dispatch and
 * the turn carries on (see the module note above).
 */
export function normalizeUpdate(update: unknown, at = new Date().toISOString()): AcpUpdate {
  const record = (update !== null && typeof update === 'object' ? update : {}) as Record<string, unknown>;
  const sessionUpdate = typeof record.sessionUpdate === 'string' ? record.sessionUpdate : 'unknown';
  const base: AcpUpdate = { kind: 'other', sessionUpdate, at, raw: update };
  const textOf = (value: unknown): string | undefined => {
    const content = value as { type?: unknown; text?: unknown } | undefined;
    return content !== null && typeof content === 'object' && content.type === 'text' && typeof content.text === 'string' ? content.text : undefined;
  };
  switch (sessionUpdate) {
    case 'agent_message_chunk': return { ...base, kind: 'message', text: textOf(record.content) };
    case 'agent_thought_chunk': return { ...base, kind: 'thought', text: textOf(record.content) };
    case 'user_message_chunk': return { ...base, kind: 'user-message', text: textOf(record.content) };
    case 'tool_call': return { ...base, kind: 'tool-call', toolCallId: stringOf(record.toolCallId), title: stringOf(record.title), status: stringOf(record.status), toolKind: stringOf(record.kind) };
    case 'tool_call_update': return { ...base, kind: 'tool-call-update', toolCallId: stringOf(record.toolCallId), title: stringOf(record.title), status: stringOf(record.status), toolKind: stringOf(record.kind) };
    case 'plan': return { ...base, kind: 'plan' };
    case 'current_mode_update': return { ...base, kind: 'mode' };
    case 'available_commands_update': return { ...base, kind: 'commands' };
    case 'config_option_update': return { ...base, kind: 'config' };
    case 'usage_update': {
      const cost = record.cost as { amount?: unknown; currency?: unknown } | undefined;
      const amount = typeof cost?.amount === 'number' ? cost.amount : undefined;
      const currency = typeof cost?.currency === 'string' ? cost.currency : undefined;
      return {
        ...base,
        kind: 'usage',
        contextUsed: typeof record.used === 'number' ? record.used : undefined,
        contextSize: typeof record.size === 'number' ? record.size : undefined,
        ...(amount !== undefined && currency !== undefined ? { cost: { amount, currency } } : {}),
      };
    }
    default: return base;
  }
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** A usage report as the protocol sends it, or `undefined` when it carried no number at all. */
function readUsage(value: unknown): AcpUsageReport | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const usage = value as Record<string, unknown>;
  const report: AcpUsageReport = {};
  let found = false;
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'thoughtTokens', 'cachedReadTokens', 'cachedWriteTokens'] as const) {
    const amount = usage[key];
    if (typeof amount === 'number' && Number.isFinite(amount)) { report[key] = amount; found = true; }
  }
  return found ? report : undefined;
}

/** Bump when the fill's ACP adapter integration changes how it starts or configures an agent. */
export const FILL_ACP_INTEGRATION_REVISION = 'fill-acp-v2';

function admitFillProfile(spec: AcpAgentSpec, profile: AcpFillProfile, executable: string, platform: string | undefined, unconfined: boolean): void {
  const refuse = (reason: string): never => {
    const message = `Fill profile refused for ${spec.id} (${executable}): ${reason}.`;
    throw new AcpFillProfileRefusal(message);
  };
  if (!unconfined && platform !== profile.platform) refuse(`verified native confinement is required on ${profile.platform}`);
  const dependency = profile.dependency;
  if (dependency === undefined) return;
  let version: unknown;
  try {
    const actual = createRequire(realpathSync(executable)).resolve(dependency.entry);
    const manifest = resolve(dirname(actual), dependency.packageFile);
    const text = withSpanSync('fs.read', { 'file.path': manifest }, () => readFileSync(manifest, 'utf8'));
    version = (JSON.parse(text) as { version?: unknown }).version;
  } catch {
    refuse(`could not establish the version of ${dependency.entry}`);
  }
  if (version !== dependency.version) refuse(`the profile requires ${dependency.entry} at version ${dependency.version}`);
}

/**
 * Start an agent process and connect to it over ACP. The connection is not
 * initialized: call `initialize()` first, as the protocol requires. A program
 * that is not on this machine fails here, naming the name looked for and the
 * PATH searched.
 */
export async function connectAcpAgent(spec: AcpAgentSpec, options: ConnectAcpOptions): Promise<AcpConnection> {
  const cwd = resolve(options.cwd);
  const searchPath = options.env?.PATH ?? process.env.PATH ?? '';
  const executable = options.transport === undefined ? resolveExecutable(spec.command, searchPath) : resolve(spec.command);
  if (executable === undefined) {
    throw new AcpError(`src/fill/acp.ts:connectAcpAgent: the agent ${spec.id} cannot be started: no program named ${JSON.stringify(spec.command)} is executable on this machine (PATH ${JSON.stringify(searchPath)})`);
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sessionTimeoutMs = options.sessionTimeoutMs ?? DEFAULT_SESSION_TIMEOUT_MS;
  for (const [name, value] of [['timeoutMs', timeoutMs], ['sessionTimeoutMs', sessionTimeoutMs]] as const) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new AcpError(`src/fill/acp.ts:connectAcpAgent: ${name} must be a positive number of milliseconds, not ${JSON.stringify(value)}`);
    }
  }
  // Detached puts the agent in its own process group, so closing ends the
  // helpers it started as well as itself.
  const profile = options.fillSandbox === true ? spec.fillProfile : undefined;
  if (profile === null) {
    const message = `Fill profile refused for ${spec.id} (${executable}): no verified shell profile for the selected executable.`;
    throw new AcpFillProfileRefusal(message);
  }
  const launch = options.transport !== undefined ? undefined : options.fillSandbox === true
    ? await fillAgentLaunch(spec, executable, { ...options, cwd })
    : { command: executable, args: [...(spec.args ?? [])], env: options.exactEnv ? options.env : { ...process.env, ...options.env }, dispose: undefined, confinement: undefined, unconfined: false, opaqueCredentials: false };
  try {
    if (profile !== undefined) admitFillProfile(spec, profile, executable, launch?.confinement, launch?.unconfined === true);
  } catch (error) {
    launch?.dispose?.();
    throw error;
  }
  const child: ChildProcess | undefined = launch === undefined ? undefined : withSpanSync('process.run', {
    'process.command': executable, 'process.args': [...(spec.args ?? [])], 'process.cwd': cwd,
  }, () => spawn(launch.command, launch.args, { cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: launch.env }));
  if (launch?.dispose !== undefined) {
    child?.once('error', launch.dispose);
  }
  if (child !== undefined && (child.stdin === null || child.stdout === null)) {
    child.kill('SIGKILL');
    throw new AcpError(`src/fill/acp.ts:connectAcpAgent: the agent ${spec.id} (${executable}) started without the pipes ACP needs`);
  }
  let stderrText = '';
  child?.stderr?.setEncoding('utf8');
  child?.stderr?.on('data', (chunk: string) => { stderrText = (stderrText + chunk).slice(-STDERR_LIMIT); });

  /**
   * How the child ended. `exit` rather than `close` decides it: a grandchild
   * that inherited the pipes keeps `close` from firing, and an agent's helper
   * process must never hold madarch's close open. The whole process group is
   * signalled on close for the same reason.
   */
  let ended = false;
  /** Why the system refused to start the program at all, when it did (a bad interpreter, say). */
  let startFailure: string | undefined;
  const finished = options.transport?.exited.then(() => { ended = true; }) ?? new Promise<void>((settle) => {
    child!.once('error', (error: Error) => { startFailure = error.message; ended = true; settle(); });
    child!.once('exit', () => { ended = true; settle(); });
  });
  const signalGroup = (signal: NodeJS.Signals): void => {
    if (child?.pid === undefined) return;
    if (process.platform === 'win32') {
      if (ended) return;
      const root = process.env['SystemRoot'];
      const command = root === undefined ? 'taskkill.exe' : resolve(root, 'System32', 'taskkill.exe');
      const args = ['/F', '/T', '/PID', String(child.pid)];
      const killer = withSpanSync('process.run', { 'process.command': command, 'process.args': args }, () => spawn(command, args, { stdio: 'ignore', windowsHide: true }));
      const fallback = (): void => { if (!ended) { try { child.kill('SIGKILL'); } catch { /* already gone */ } } };
      killer.once('error', fallback);
      killer.once('exit', (code) => { if (code !== 0) fallback(); });
      return;
    }
    try { process.kill(-child.pid, signal); }
    catch { if (!ended) { try { child.kill(signal); } catch { /* already gone */ } } }
  };

  interface SessionState {
    updates: AcpUpdate[];
    text: string[];
    onUpdate?: (update: AcpUpdate) => void;
    diagnostics: ReturnType<typeof acpCommandDiagnostics>;
    permissionKinds: Map<string, string>;
    /** The last context window the agent reported, whenever it reported it. */
    context?: { used: number; size: number };
    /** The options the agent last stated (`configOptions`), moved by its answers and by `config_option_update`. */
    options: AcpConfigOption[];
    /** The model list of the protocol's earlier form, and the model it named, as last stated. */
    models: AcpSession['models'];
    reportedModel: string | null;
    /** What madarch asked the session to run as; never a value a spend is signed with. */
    requested: string | null;
  }
  const sessions = new Map<string, SessionState>();
  const reloading = new Map<string, { prompt: boolean }>();
  let disconnected = false;
  let resolveClosed: () => void = () => undefined;
  const closedPromise = new Promise<void>((settle) => { resolveClosed = settle; });
  const settleClosed = (): void => { disconnected = true; resolveClosed(); };

  const refused = (method: string, params: unknown, message: string): void => {
    const sessionId = typeof params === 'object' && params !== null && typeof (params as { sessionId?: unknown }).sessionId === 'string' ? (params as { sessionId: string }).sessionId : null;
    options.onRefused?.({ method, sessionId, params, message });
  };
  const refuseTerminal = (method: string, params: unknown): never => {
    const message = `the agent called ${method}, which madarch does not offer: the client has no terminal`;
    refused(method, params, message);
    throw new Error(message);
  };

  const secrets = ['MADARCH_RUN_TOKEN', ...(spec.fillAccess?.environment ?? [])]
    .map(name => options.env?.[name] ?? launch?.env?.[name]).filter((value): value is string => Boolean(value));
  // The adapter may use credentials from disk that the launcher cannot enumerate safely.
  const keepDiagnosticText = options.env?.MADARCH_RUN_TOKEN !== undefined && launch?.opaqueCredentials === false;

  const app = acp.client({ name: 'madarch' })
    .onNotification(acp.methods.client.session.update, (context) => {
      const notification = context.params;
      const update = { ...normalizeUpdate(notification.update), sessionId: notification.sessionId };
      const replay = reloading.get(notification.sessionId);
      if (replay !== undefined) {
        if (update.kind === 'user-message') replay.prompt = true;
        return;
      }
      const session = sessions.get(notification.sessionId);
      if (session !== undefined) {
        if (profile?.permissionKindFromCall === true && update.kind === 'tool-call'
          && (update.status === 'pending' || update.status === 'in_progress')
          && update.toolCallId !== undefined && update.toolKind !== undefined && session.permissionKinds.size < 64) {
          session.permissionKinds.set(update.toolCallId, update.toolKind);
        }
        if (update.kind === 'tool-call' || update.kind === 'tool-call-update') {
          if (update.toolCallId !== undefined && (update.status === 'completed' || update.status === 'failed')) {
            session.permissionKinds.delete(update.toolCallId);
          }
          const diagnostic = session.diagnostics.observe(update.raw);
          if (diagnostic !== undefined) update.diagnostic = diagnostic;
        }
        session.updates.push(update);
        if (update.kind === 'message' && update.text !== undefined) session.text.push(update.text);
        if (update.kind === 'usage' && update.contextUsed !== undefined && update.contextSize !== undefined) session.context = { used: update.contextUsed, size: update.contextSize };
        // A config change the agent announces is the session's current state, exactly as `set_config_option`'s answer is:
        // the model it names is the model the next turn runs as (madarch-stm0.15, the model snapshot).
        if (update.kind === 'config') {
          const announced = readConfigOptions((notification.update as { configOptions?: unknown } | null | undefined)?.configOptions);
          if (announced.length > 0) session.options = announced;
        }
        session.onUpdate?.(update);
      }
      options.onUpdate?.(update);
    })
    // The fill's default is still CLI-based. A host may explicitly provide file
    // operations. An execute permission authorizes the child launched for this fill.
    .onRequest(acp.methods.client.session.requestPermission, (context) => {
      const { sessionId, toolCall, options: choices } = context.params;
      const session = sessions.get(sessionId);
      const reported = profile?.permissionKindFromCall === true ? session?.permissionKinds.get(toolCall.toolCallId) : undefined;
      if (launch !== undefined && options.fillSandbox === true && session !== undefined && (toolCall.kind ?? reported) === 'execute') {
        const allow = choices.find(choice => choice.kind === 'allow_once');
        if (allow !== undefined) return { outcome: { outcome: 'selected' as const, optionId: allow.optionId } };
      }
      refused('session/request_permission', context.params, 'this permission request is cancelled: only a live fill session may execute locally');
      return { outcome: { outcome: 'cancelled' as const } };
    })
    .onRequest(acp.methods.client.fs.readTextFile, async (context) => {
      if (options.files?.readTextFile !== undefined) {
        try { return await options.files.readTextFile(context.params); }
        catch (error) {
          const failure = await wrapped(error, 'fs/read_text_file');
          refused('fs/read_text_file', context.params, failure.message);
          throw failure;
        }
      }
      const message = 'the agent called fs/read_text_file, which madarch does not offer: read pinned code with madarch ls, cat and grep';
      refused('fs/read_text_file', context.params, message);
      throw new Error(message);
    })
    .onRequest(acp.methods.client.fs.writeTextFile, async (context) => {
      if (options.files?.writeTextFile !== undefined) {
        try { return await options.files.writeTextFile(context.params) ?? {}; }
        catch (error) {
          const failure = await wrapped(error, 'fs/write_text_file');
          refused('fs/write_text_file', context.params, failure.message);
          throw failure;
        }
      }
      const message = 'the agent called fs/write_text_file, which madarch does not offer: submit through madarch fill unit';
      refused('fs/write_text_file', context.params, message);
      throw new Error(message);
    })
    .onRequest(acp.methods.client.terminal.create, (context) => refuseTerminal('terminal/create', context.params))
    .onRequest(acp.methods.client.terminal.output, (context) => refuseTerminal('terminal/output', context.params))
    .onRequest(acp.methods.client.terminal.release, (context) => refuseTerminal('terminal/release', context.params))
    .onRequest(acp.methods.client.terminal.waitForExit, (context) => refuseTerminal('terminal/wait_for_exit', context.params))
    .onRequest(acp.methods.client.terminal.kill, (context) => refuseTerminal('terminal/kill', context.params));

  const stream = acp.ndJsonStream(
    options.transport?.input ?? Writable.toWeb(child!.stdin!) as unknown as WritableStream<Uint8Array>,
    options.transport?.output ?? Readable.toWeb(child!.stdout!) as unknown as ReadableStream<Uint8Array>,
  );
  const client = withSpanSync('agent.connect', { 'process.command': spec.command }, () => app.connect(stream));
  void client.closed.then(() => settleClosed());
  void finished.then(() => settleClosed());

  /**
   * One request, raised on failure as a plain error whose message is the
   * detail: the caller wraps it once, with the method, the agent and its path.
   * A `null` bound means no bound — a prompt turn may legitimately run for
   * minutes, and the unit's own limits end it (decision 0026).
   */
  async function request<T>(method: string, params: unknown, bound: number | null): Promise<T> {
    return await withSpan('agent.request', { 'agent.method': method, 'process.command': spec.command }, async () => {
      const call = Promise.race([
        client.agent.request(method, params as never) as Promise<T>,
        closedPromise.then(() => { throw new Error('the ACP connection closed'); }),
      ]);
      if (bound === null) return await call;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timed = new Promise<never>((_never, refuse) => {
        timer = setTimeout(() => refuse(new Error(`it did not answer within ${bound} ms`)), bound);
      });
      try {
        return await Promise.race([call, timed]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    });
  }

  /**
   * Wrap a failure so it names the ACP method, the agent, the program's full
   * path and folder, how the process ended and the end of what it wrote on
   * standard error. A message this module already wrote is complete and is
   * returned as it is, so a reader is never shown the same sentence twice.
   */
  async function wrapped(error: unknown, method: string): Promise<Error> {
    if (error instanceof AcpError) return error;
    // How the child ended is part of the evidence, and it may still be
    // settling when the request rejects — a program that cannot exec, say.
    if (!ended && startFailure === undefined) {
      await Promise.race([finished, new Promise<void>((settle) => { const timer = setTimeout(settle, 100); timer.unref?.(); })]);
    }
    const detail = error instanceof Error ? error.message : String(error);
    const code = error instanceof acp.RequestError ? ` (protocol error ${error.code}${error.code === AUTHENTICATION_REQUIRED ? ': the agent requires authentication' : ''})` : '';
    const end = child?.signalCode != null
      ? `; the process was ended by ${child.signalCode}`
      : child?.exitCode != null
        ? `; the process exited with ${String(child.exitCode)}`
        : startFailure === undefined ? '' : `; the process could not start: ${startFailure}`;
    const text = launch?.opaqueCredentials === true ? '' : (options.transport?.stderr() ?? stderrText).trim();
    const tail = text === '' ? '' : `; its standard error ended with: ${text}`;
    const failure = `the agent ${spec.id} (${executable}) in ${cwd} failed: ${detail}${code}${end}`;
    const message = redactAcpText(`src/fill/acp.ts:${method}: ${failure}${tail}`, secrets);
    if (error instanceof acp.RequestError) {
      // OpenCode publishes provider status and retryAfterMs in JSON-RPC error data.
      const data = error.data as { status?: unknown; errorName?: unknown; errorKind?: unknown; retryAfterMs?: unknown } | null;
      if (error.code === 429 || data?.status === 429 || data?.errorName === 'provider.rate-limit' || data?.errorKind === 'rate_limit') {
        const delay = data?.retryAfterMs;
        return new AcpRateLimit(message, typeof delay === 'number' && Number.isSafeInteger(delay) && delay > 0 ? delay : null);
      }
      // The documented ACP unknown-session code and the adapter's reported equivalent.
      if (method === 'session/prompt' && (error.code === -32002 || error.message === 'Session not found' || (error.data as { details?: unknown } | null)?.details === 'Session not found')) {
        return new AcpConnectionLost(message);
      }
    }
    if (disconnected || ended) return new AcpConnectionLost(message);
    if (method === acp.methods.agent.session.new || method === acp.methods.agent.session.load) {
      const details = error instanceof acp.RequestError ? (error.data as { details?: unknown } | null)?.details : undefined;
      const extra = typeof details === 'string' ? `. Adapter details: ${details}` : '';
      const diagnostic = redactAcpText(`src/fill/acp.ts:663: ${method}: ${failure}${extra}`, secrets);
      return new AcpSessionOpenError(message, diagnostic);
    }
    return new AcpError(message);
  }

  let initialized: AcpInitializeResult | undefined;
  /** Set by `close()`: a turn in flight then ends as cancelled, since it was madarch that ended it. */
  let closing = false;
  let closePromise: Promise<void> | undefined;
  let cancelTimedOut = false;
  const cancellations = new Set<Promise<void>>();

  const connection: AcpConnection = {
    spec,
    executable,
    closed: closedPromise,
    stderr: () => options.transport?.stderr() ?? stderrText,
    async initialize() {
      if (initialized !== undefined) return initialized;
      let answer: acp.InitializeResponse;
      try {
        answer = await withSpan('agent.request', { 'agent.method': acp.methods.agent.initialize, 'process.command': spec.command }, async () => await request<acp.InitializeResponse>(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: { fs: { readTextFile: options.files?.readTextFile !== undefined, writeTextFile: options.files?.writeTextFile !== undefined }, terminal: false },
          clientInfo: { name: 'madarch', title: 'madarch', version: runningVersion() },
        }, timeoutMs));
      } catch (error) {
        throw await wrapped(error, 'initialize');
      }
      if (answer.protocolVersion !== acp.PROTOCOL_VERSION) {
        const refusal = await wrapped(new Error(`it answered protocol version ${String(answer.protocolVersion)}; madarch speaks version ${acp.PROTOCOL_VERSION}`), 'initialize');
        await connection.close();
        throw refusal;
      }
      const info = answer.agentInfo;
      if (profile !== undefined) {
        const source = spec.foundIn === 'madarch' ? "madarch's adapter folder" : spec.foundIn === 'path' ? 'PATH' : 'an explicit command';
        const version = info?.version;
        const reported = versionForDiagnostic(version);
        const diagnostic = {
          agent: spec.id, executable: redactAcpText(executable, secrets), source, requiredVersion: profile.version,
          reportedVersion: reported === null ? null : redactAcpText(reported, secrets),
          loadSession: answer.agentCapabilities?.loadSession === true,
        };
        if (version !== profile.version) {
          const message = `Fill profile refused for ${spec.id} (${diagnostic.executable} from ${source}): requires ${profile.version}; initialize reported ${diagnostic.reportedVersion ?? 'no usable version'}.`;
          log.warn('ACP fill sandbox handshake refused', diagnostic);
          await connection.close();
          throw new AcpFillProfileRefusal(message);
        }
        log.info('ACP fill sandbox handshake verified', diagnostic);
      }
      const result: AcpInitializeResult = {
        protocolVersion: answer.protocolVersion,
        ...(info === undefined || info === null ? {} : { agentInfo: { ...(typeof info.name === 'string' ? { name: info.name } : {}), ...(typeof info.title === 'string' ? { title: info.title } : {}), ...(typeof info.version === 'string' ? { version: info.version } : {}) } }),
        agentCapabilities: (answer.agentCapabilities ?? {}) as Record<string, unknown>,
        authMethods: (answer.authMethods ?? []).map((method) => ({
          id: method.id,
          ...(typeof method.name === 'string' ? { name: method.name } : {}),
          ...(typeof method.description === 'string' ? { description: method.description } : {}),
        })),
      };
      initialized = result;
      return result;
    },
    newSession: (options) => openSession(options),
    loadSession: (sessionId, options) => openSession(options, sessionId),
    close() {
      closePromise ??= (async () => {
        closing = true;
        await Promise.all(cancellations);
        sessions.clear();
        try { client.close(); } catch { /* already closed */ }
        if (options.transport !== undefined) {
          await options.transport.close();
        } else {
          // A missing answer earns a hard tree stop. Ordinary shutdown gives the tree a chance to exit.
          signalGroup(cancelTimedOut ? 'SIGKILL' : 'SIGTERM');
          if (!cancelTimedOut && process.platform !== 'win32') setTimeout(() => signalGroup('SIGKILL'), KILL_GRACE_MS).unref();
          if (!ended) await finished;
          if (options.fillSandbox === true && process.platform !== 'win32') signalGroup('SIGKILL');
          child?.stdin?.destroy();
          child?.stdout?.destroy();
          child?.stderr?.destroy();
          launch?.dispose?.();
        }
        settleClosed();
      })();
      return closePromise;
    },
  };

  async function openSession(sessionOptions: AcpSessionOptions, saved?: string): Promise<AcpSession> {
    if (initialized === undefined) {
      throw new AcpError(`src/fill/acp.ts:newSession: the connection to ${spec.id} (${executable}) must be initialized before a session is created`);
    }
    // The protocol lets a session name its own absolute folder, and this
    // client does not narrow that: the folder the caller asks for is the one
    // the agent is sent.
    const sessionCwd = resolve(sessionOptions.cwd);
    const method = saved === undefined ? acp.methods.agent.session.new : acp.methods.agent.session.load;
    if (saved !== undefined && initialized.agentCapabilities.loadSession !== true) {
      const message = `src/fill/acp.ts:754: session/load: the agent ${spec.id} (${executable}) in ${cwd} did not advertise loadSession`;
      throw new AcpSessionOpenError(message, message);
    }
    type SessionAnswer = acp.LoadSessionResponse & { sessionId?: string };
    let answer: SessionAnswer;
    const replay = { prompt: false };
    if (saved !== undefined) reloading.set(saved, replay);
    try {
      // ACP requires a server list when opening or restoring a session.
      answer = await request<SessionAnswer>(method, {
        cwd: sessionCwd, mcpServers: [], ...(saved === undefined ? {} : { sessionId: saved }),
      }, sessionTimeoutMs);
    } catch (error) {
      throw await wrapped(error, method);
    } finally {
      if (saved !== undefined) reloading.delete(saved);
    }
    const sessionId = saved ?? answer.sessionId;
    if (typeof sessionId !== 'string' || sessionId === '') {
      throw await wrapped(new Error('it answered session/new without a session id'), 'session/new');
    }
    const state: SessionState = {
      updates: [], text: [], diagnostics: acpCommandDiagnostics(secrets, keepDiagnosticText), permissionKinds: new Map(),
      options: readConfigOptions(answer.configOptions),
      models: readModels((answer as { models?: unknown }).models),
      reportedModel: typeof (answer as { models?: { currentModelId?: unknown } }).models?.currentModelId === 'string'
        ? (answer as { models?: { currentModelId?: string } }).models!.currentModelId! : null,
      requested: null,
    };
    sessions.set(sessionId, state);
    let turns = 0;
    let reports = 0;
    let last: AcpUsageReport | undefined;
    let inFlight = false;
    let pendingTurn: Promise<AcpPromptResult> | undefined;
    let cancellation: Promise<void> | undefined;
    const cancel = async (): Promise<void> => {
      if (cancellation !== undefined) return;
      const turn = pendingTurn;
      const sent = client.agent.notify(acp.methods.agent.session.cancel, { sessionId }).catch(() => undefined);
      if (turn === undefined) { await sent; return; }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<boolean>((settle) => { timer = setTimeout(() => settle(true), CANCEL_GRACE_MS); });
      const wait = Promise.race([turn.then(() => false, () => false), expired]).then((timedOut) => {
        clearTimeout(timer);
        cancelTimedOut ||= timedOut;
        if (timedOut && !closing) void connection.close().catch(() => undefined);
      }).finally(() => {
        cancellation = undefined;
        cancellations.delete(wait);
      });
      cancellation = wait;
      cancellations.add(wait);
    };
    const session: AcpSession = {
      sessionId,
      ...(saved === undefined ? {} : { replayedPrompt: replay.prompt }),
      modes: answer.modes,
      get configOptions() { return state.options; },
      get models() { return state.models; },
      get model() { return session.modelState().effective; },
      modelState() {
        const option = state.options.find((held) => held.category === 'model' || held.id === 'model');
        // The current option is the agent's own answer; the earlier form answers only when the current options name no
        // model at all, and the caller's request never stands in for either.
        const confirmed = option?.current ?? state.models?.current ?? null;
        return { requested: state.requested, confirmed, reported: state.reportedModel, effective: confirmed ?? state.reportedModel };
      },
      async setConfigOption(configId, value) {
        // Whether this option is the model is read before the answer replaces the options: the answer is the whole state
        // and may name the option differently.
        const wasModel = configId === 'model' || state.options.some((option) => option.id === configId && option.category === 'model');
        let response: { configOptions?: unknown } | undefined;
        try {
          response = await withSpan('agent.request', { 'agent.method': acp.methods.agent.session.setConfigOption, 'process.command': spec.command }, async () => await request<{ configOptions?: unknown } | undefined>(acp.methods.agent.session.setConfigOption, { sessionId, configId, value }, sessionTimeoutMs));
        } catch (error) {
          throw await wrapped(error, 'session/set_config_option');
        }
        // A readable answer is the whole state after the change. Until the agent sends one,
        // keep the last state it reported.
        const whole = readConfigOptions(response?.configOptions);
        if (whole.length > 0) state.options = whole;
        // A model option is the model madarch asked for; the request stands beside the agent's answer, never in it.
        if (wasModel) state.requested = value;
      },
      async setModel(modelId) {
        try {
          await withSpan('agent.request', { 'agent.method': 'session/set_model', 'process.command': spec.command }, async () => await request('session/set_model', { sessionId, modelId }, sessionTimeoutMs));
        } catch (error) {
          throw await wrapped(error, 'session/set_model');
        }
        state.requested = modelId;
        if (state.models !== null) state.models = { ...state.models, current: modelId };
      },
      running: () => inFlight,
      usage() {
        return { ...(last ?? {}), reported: reports > 0, turns, reports, ...(state.context === undefined ? {} : { context: state.context }) };
      },
      async prompt(text, promptOptions) {
        if (inFlight || cancellation !== undefined) throw new AcpError(`src/fill/acp.ts:prompt: session ${sessionId} of ${spec.id} (${executable}) already has a prompt in flight`);
        if (!text.trim()) throw new AcpError(`src/fill/acp.ts:prompt: the prompt for session ${sessionId} of ${spec.id} (${executable}) is empty`);
        const signal = promptOptions?.signal;
        // A turn the caller gave up on before it was sent is no turn: nothing goes to the agent, and the end is the
        // cancel the caller asked for rather than a failure of an agent that was never asked.
        if (signal?.aborted === true) return { stopReason: 'cancelled', text: '', updates: [] };
        inFlight = true;
        state.updates = [];
        state.text = [];
        state.onUpdate = (update) => promptOptions?.onUpdate?.(update);
        /** Whether the agent ended this turn itself: a bound that passes afterwards has nothing to cancel. */
        let settled = false;
        /**
         * The turn ran: counted once. A turn ended by the caller's bound ran as much as one the agent answered —
         * what the agent did not report is its usage, not the turn.
         */
        let counted = false;
        const countTurn = (): void => { if (!counted) { counted = true; turns += 1; } };
        /** The turn as the agent ends it, read the way this module reads an agent's end. */
        const answered = async (): Promise<AcpPromptResult> => {
          try {
            const answer = await withSpan('agent.request', { 'agent.method': acp.methods.agent.session.prompt, 'process.command': spec.command }, async () => await request<acp.PromptResponse>(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text }] }, null));
            countTurn();
            const usage = readUsage(answer.usage);
            if (usage !== undefined) { reports += 1; last = usage; }
            return { stopReason: String(answer.stopReason), text: state.text.join(''), ...(usage === undefined ? {} : { usage }), updates: [...state.updates] };
          } catch (error) {
            // A cancelled turn may end as the protocol's own `-32800` instead
            // of a `cancelled` stop reason, and a turn cut short by this
            // client's own close is a cancel too; all three mean the same to a
            // caller.
            if (closing || (error instanceof acp.RequestError && error.code === REQUEST_CANCELLED)) {
              countTurn();
              return { stopReason: 'cancelled', text: state.text.join(''), updates: [...state.updates] };
            }
            throw await wrapped(error, 'session/prompt');
          } finally {
            settled = true;
            pendingTurn = undefined;
          }
        };
        /** The caller's own end of the turn: the protocol's cancel, and this client's answer without waiting. */
        const turn = pendingTurn = answered();
        let release: (() => void) | undefined;
        const ended = signal === undefined ? undefined : new Promise<AcpPromptResult>((settle) => {
          const onAbort = (): void => {
            // A turn the agent already ended is no turn to cancel: the bound arrived after the answer.
            if (settled) return;
            // `session/cancel` is a notification and an agent may answer it or not — and its write is queued behind
            // the prompt's own on this connection, which an agent that stopped reading its standard input never
            // drains. The turn therefore ends here, on the caller's word, and the cancel is sent behind it: a bound
            // that waited for a pipe would be no bound at all (madarch-tzte.38).
            void cancel();
            countTurn();
            settle({
              stopReason: 'cancelled', text: state.text.join(''), updates: [...state.updates],
              usageAfterCancel: turn.then((answer) => answer.usage, () => undefined),
            });
          };
          signal.addEventListener('abort', onAbort, { once: true });
          release = () => signal.removeEventListener('abort', onAbort);
        });
        try {
          return ended === undefined ? await turn : await Promise.race([turn, ended]);
        } finally {
          release?.();
          inFlight = false;
          state.onUpdate = undefined;
          state.diagnostics.clear();
          state.permissionKinds.clear();
        }
      },
      cancel,
    };
    if (profile?.mode !== undefined) {
      const mode = profile.mode;
      const reported = () => state.options.find(option => option.id === mode.id)?.current ?? answer.modes?.currentModeId;
      let reason = 'the adapter did not confirm its verified session mode.';
      try {
        if (mode.select === true && reported() !== mode.value) await session.setConfigOption(mode.id, mode.value);
        if (reported() === mode.value) return session;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        reason = `could not select verified session mode ${mode.value}: ${detail}`;
      }
      sessions.delete(sessionId);
      await connection.close().catch(() => undefined);
      const message = redactAcpText(`Fill profile refused for ${spec.id} (${executable}): ${reason}`, secrets);
      throw new AcpSessionOpenError(message, message);
    }
    return session;
  }
  return connection;
}
