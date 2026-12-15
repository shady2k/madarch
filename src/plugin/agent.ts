import type { FillRunEndpoint } from '../fill/attempt-listener.js';
/** Host-side ACP agent bridge: graph-only reads, explicit writes and validated extraction results. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Value } from 'typebox/value';
import { Type, type Static } from 'typebox';
import { agentExchangeFolder, AgentExchangeRecorder, type AgentGraphReadSink } from '../fill/agent-exchange.js';
import { englishOnly } from './english-task.js';
import { byCodePoint } from '../model/order.js';
import { choicesOf, type AgentPreferences } from '../fill/acp-choices.js';
import { AcpConnectionLost, AcpRateLimit, AcpSessionOpenError, type AcpAgentSpec, type AcpConnection, type ConnectAcpOptions } from '../fill/acp.js';
import { AcpRecovery, type AcpRecoveryClock } from './agent-recovery.js';
import { log } from '../obs/log.js';
import type { AgentMeter } from '../fill/agent-meter.js';
import { attemptOutput } from './agent-sandbox.js';
import { AgentFactTurnFailure, type AgentFileTurn } from '../fill/agent-facts.js';
import type { AgentSubmissionView } from '../fill/agent-submit.js';
import type { TurnBreaker } from '../fill/turn-breaker.js';
import { startSpan, withSpan, withSpanSync } from '../obs/trace.js';
import type { PluginManifest } from './closure.js';
import { UnitBoundStop } from '../fill/unit-bound.js';
import type { GraphAnswerer } from './host.js';
import { PluginUnitResult, PluginFactsOperation, type PluginContractDeclaration } from './protocol.js';

import { validateUnitResult } from './results.js';

const AgentExtraction = Type.Object({ ...PluginUnitResult.properties, ...PluginFactsOperation.properties }, { additionalProperties: false });
type AgentExtraction = Static<typeof AgentExtraction>;

import { visibleSourcePath } from '../knowledge/product-pinned-source.js';
import { fileRepositoryOf, resolveFileText, type FileTextRole } from '../knowledge/file-text-kind.js';

/**
 * Where this module's own failures stand: its source path, never the path of the file the engine was
 * bundled into. A packaged binary's `import.meta.url` is `/$bunfs/root/<binary>` (madarch-64o5.200),
 * and a reader of the run's journal or of its logs is shown the source the failure names, not the
 * bundle the engine happens to be shipped in.
 */
const WHERE = 'src/plugin/agent.ts:1';

export interface PluginAgentReport {
  readonly unitId: string;
  readonly agentId: string;
  readonly sessionId: string;
  /** The model the turn ran as, as the agent answered it; null when it named none. */
  readonly model: string | null;
  /**
   * The same answer split into what madarch asked for, what the agent's options confirm and what the earlier form
   * reported (madarch-stm0.15): the snapshot taken when the turn's prompt was sent, so the run's record keeps all three.
   */
  readonly modelState: import('../fill/acp.js').AcpModelState;
  readonly usage: ReturnType<import('../fill/acp.js').AcpSession['usage']>;
}

/** Adapter configuration is host-owned and never becomes plugin closure data. */
export type PluginAgentConnection = AcpConnection & { freeze?(): void; thaw?(): void };

export interface PluginAgentOptions {
  readonly adapter: AcpAgentSpec;
  readonly adapterRevision?: string;
  readonly reasoningUnavailable?: boolean;
  readonly preferences?: AgentPreferences;
  /** Host-owned adapter environment, including the person’s authentication settings. */
  readonly environment?: Readonly<Record<string, string>>;
  /**
   * Reads one blob's text through the same plugin path a page uses (decision 0037): the host supplies it, and the agent's
   * file reads ask it by the blob id the graph holds, never by a working-copy path.
   */
  readonly readFile?: (request: { readonly repository: string; readonly blob: string; readonly from?: number; readonly limit?: number }) => Promise<string>;
  /** Reads the blob value and its historical assertion in the same admitted graph snapshot. */
  readonly readFileFact?: (file: import('./protocol.js').PluginEntityRef, field: string) => Promise<{ readonly value: unknown; readonly assertionUid?: string }>;
  /** The roles a file's entity names its repository and blob by; the catalogue's when a product declares none (0037). */
  readonly fileText?: FileTextRole;
  /** Repository identities mapped to writable host folders. Missing identities cannot be written. */
  readonly repositories?: Readonly<Record<string, string>>;
  /** Product-owned agent folder. Callers that omit it use ephemeral sessions. */
  readonly cwd?: string;
  /** The plugin, run and inputs owning a recoverable session in the host store. */
  readonly recovery?: { readonly folder: string; readonly plugin: string; readonly run: string; readonly inputs: string; readonly clock?: AcpRecoveryClock };
  /** The queue worker keeps the current claim after an API restart once an ACP turn has started. */
  readonly onTurnStarted?: () => void;
  readonly runEndpoint?: FillRunEndpoint;
  readonly workspaceGuide?: string;
  /** Starts the host-supervised adapter process. */
  readonly connect: (spec: AcpAgentSpec, options: ConnectAcpOptions) => Promise<PluginAgentConnection>;
  /** A catalogue agent's contract, derived by the host from the product's bound kinds. */
  readonly outputs?: PluginContractDeclaration;
  readonly evidenceContracts?: readonly Pick<import('../graph/contract.js').VertexContract, 'name' | 'evidence'>[];
  /** Host-owned meter for this plugin unit; task text cannot choose its kind or field. */
  readonly meter?: AgentMeter;
  /**
   * What the unit's submission holds (ALX-2178, PR 1, sections 3 and 4): the facts the one writer committed
   * batch by batch, the places it could not take, and the final marker the agent stated. The bridge reads the agent's
   * answer from here and from nothing else; the chat text is no channel for facts.
   */
  readonly readSubmission?: () => AgentSubmissionView | undefined;
  readonly collectFacts?: (turn: AgentFileTurn) => Promise<AgentSubmissionView>;
  /**
   * The turn's hard loop breaker (owner's decision, 2026-11-30): every tool call this bridge makes — a file read, a
   * refused method, the graph server's own calls — is counted before it runs, and a tripped breaker cuts the turn.
   */
  readonly breaker?: TurnBreaker;
  /**
   * The words the run's own soft pause has to say, taken once (owner's decision, 2026-11-30): the notice stated at four
   * fifths rides the next prompt when no tool answer carried it first, and never every later prompt (review ALX-2214).
   */
  readonly notice?: () => string | undefined;
  /**
   * A sign of life for the unit whose agent works (owner's decision, 2026-11-15): the host calls its heartbeat deadline
   * into silence, and an agent that thinks for minutes between answers must not be read as a stopped plugin.
   */
  readonly onActivity?: (unitId: string) => void;
  /** Host attribution writer receives the actual session identity and its reported usage. */
  readonly onSession?: (metadata: PluginAgentReport) => void;
  /**
   * Where the unit's whole ACP exchange is kept (madarch-64o5.88): the fill run it belongs to and the store's `traces`
   * folder. Left out, the unit runs as before and madarch keeps no exchange of its own.
   */
  readonly exchange?: { readonly run: string; readonly traces: string; readonly generation?: number; readonly attempt?: number };
  /** Where the turn's graph text reads are told, which the exchange records beside the files the agent opened (ALX-3124). */
  readonly graphReads?: AgentGraphReadSink;
  /**
   * The turn's own normalized journal (madarch-47vw.1): the plan the agent states and the calls the host confirms. What it
   * keeps is the host's own vocabulary — a static plan category, a tool madarch answered — never the agent's words.
   */
  readonly journal?: import('../fill/agent-journal.js').AgentJournalRecorder;
}

type AgentPart = NonNullable<PluginManifest['agent']>;

/** A canonical virtual file name, without a leading slash. */
function virtualPath(path: string): string {
  const clean = path.startsWith('/') ? path.slice(1) : path;
  if (!clean || clean.includes('\\') || clean.includes('\0') || clean.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error(`${WHERE}: refused non-canonical virtual path ${JSON.stringify(path)}`);
  return clean;
}

function under(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => {
    const clean = root === '/' || root === '.' ? '' : virtualPath(root.endsWith('/') ? root.slice(0, -1) : root);
    return clean === '' || path === clean || path.startsWith(`${clean}/`);
  });
}

/** One bridge is retained for the plugin session and owns every agent connection it starts. */
export class PluginAgentBridge {
  private readonly connections = new Set<PluginAgentConnection>();
  private readonly metering = new Set<Promise<unknown>>();
  private paused = false;
  private readonly turns = new Set<AbortController>();
  private readonly activeUnits = new Set<string>();
  private closed = false;
  constructor(private readonly part: AgentPart, private readonly options: PluginAgentOptions, private readonly graph: GraphAnswerer, private readonly outputs: PluginContractDeclaration) {}

  async run(unitId: string, task: unknown): Promise<AgentExtraction> {
    if (this.closed) throw new Error(`${WHERE}: the plugin agent bridge is closed`);
    if (this.activeUnits.has(unitId)) throw new Error(`${WHERE}: unit ${unitId} already has an agent turn`);
    return await withSpan('plugin.agent.run', { 'madarch.plugin.unit': unitId, 'madarch.agent': this.options.adapter.id }, async (span) => {
      const collectFacts = this.options.collectFacts;
      const acpReadFiles = this.part.acpReadFiles === true;
      const roles = this.options.fileText ?? resolveFileText();
      const files = acpReadFiles ? await this.graph.files('**/*') : [];
      const byPath = new Map<string, { file: (typeof files)[number]; repository: string; path: string }>();
      for (const file of files) {
        const repository = fileRepositoryOf(roles, file.keyEdges ?? {});
        const path = file.key[roles.path] ?? await this.graph.value(file.kind, file.key, roles.path, file.keyEdges);
        if (repository === undefined || typeof path !== 'string' || !visibleSourcePath(path, roles.exclusions)) continue;
        const name = virtualPath(`${repository}/${path}`);
        if (under(name, this.part.roots)) {
          if (byPath.has(name)) throw new Error(`${WHERE}: graph files ambiguously map ${name}`);
          byPath.set(name, { file, repository, path });
        }
      }
      if (this.activeUnits.has(unitId)) throw new Error(`${WHERE}: unit ${unitId} already has an agent turn`);
      this.activeUnits.add(unitId);
      this.options.onActivity?.(unitId);
      const controller = new AbortController();
      this.turns.add(controller);
      // The exchange is madarch's own record of the unit (madarch-64o5.88): it starts before the agent does, so a unit
      // that never answered still leaves what it was given and why it failed.
      const exchange = this.options.exchange === undefined ? undefined : new AgentExchangeRecorder({
        folder: agentExchangeFolder(this.options.exchange.traces, this.options.exchange.run),
        run: this.options.exchange.run, unit: unitId, agent: this.options.adapter.id,
        generation: this.options.exchange.generation, attempt: this.options.exchange.attempt,
      });
      const prompt = `${this.options.workspaceGuide === undefined ? '' : this.options.workspaceGuide + '\n\n'}${this.part.prompt}\nTask: ${JSON.stringify(englishOnly(task ?? null))}`;
      exchange?.setGiven({ prompt, task: englishOnly(task ?? null), files: [...byPath.keys()].sort(byCodePoint) });
      // A read through the graph is a read of the unit's exchange: `graph_text` answers a document's or a file's text
      // without the file callbacks, and a panel that counts reads must not call that "no file opened" (ALX-3124).
      if (this.options.graphReads !== undefined) {
        this.options.graphReads.tell = (read) => exchange?.fileOpen({
          ...read.source, graph: { kind: read.kind, key: read.key, field: read.field, ...(read.label === undefined ? {} : { label: read.label }) },
          line: read.lineStart, limit: Math.max(1, read.lineEnd - read.lineStart + 1), bytes: read.bytes,
        });
      }
      const scope = collectFacts === undefined ? this.options.recovery : undefined;
      let recovery: AcpRecovery | undefined;
      const meterIdentity = {};
      let connection: PluginAgentConnection | undefined;
      const disconnect = async (): Promise<void> => {
        if (connection === undefined) return;
        const held = connection;
        connection = undefined;
        this.connections.delete(held);
        await held.close();
      };
      let sessionId: string | undefined;
      let promptSent = false;
      /** The empty folder the agent runs in: made for the session, and removed with it. */
      let workspace: string | undefined;
      let completed = false;
      const checkSession = (id: string): void => {
        if (sessionId === undefined || id !== sessionId || this.closed) throw new Error(`${WHERE}: file request names no active agent session`);
      };
      try {
        // The agent runs in an empty scratch folder. File reads use the graph CLI unless the plugin explicitly requests graph file
        // reads through ACP, in which case only blobs under its virtual roots are available.
        if (scope !== undefined) {
          recovery = new AcpRecovery(scope.folder, scope.plugin, this.options.adapter.id, scope.run, unitId, prompt, scope.clock, scope.inputs);
          workspace = recovery.workspace;
          const folder = workspace;
          withSpanSync('fs.mkdir', { 'file.path': folder }, () => mkdirSync(folder, { recursive: true, mode: 0o700 }));
        } else {
          workspace = mkdtempSync(join(tmpdir(), 'madarch-agent-session-'));
        }
        const collect = collectFacts === undefined ? undefined : attemptOutput(workspace);
        const settle = async (stopReason: string, text: string, usageReported: boolean, bound?: string) => {
          await disconnect();
          const bytes = withSpanSync('fill.agent.collect', {}, () => {
            try { return collect!(); }
            catch (error) { throw new Error('Could not collect out/facts.jsonl: ' + (error as Error).message, { cause: error }); }
          });
          try { return await collectFacts!({ bytes, stopReason, text, usageReported, bound }); }
          catch (error) {
            if (error instanceof AgentFactTurnFailure) {
              let diagnostic = error.message;
              const secrets = [this.options.runEndpoint?.token,
                ...(this.options.adapter.fillAccess?.environment ?? []).map(name => this.options.environment?.[name])];
              for (const secret of secrets) {
                if (secret) diagnostic = diagnostic.replaceAll(secret, '[redacted]');
              }
              throw new AgentFactTurnFailure(diagnostic.slice(0, 500));
            }
            throw error;
          }
        };
        const sessionOptions = { cwd: workspace };
        const run = this.options.runEndpoint;
        const connectOptions: ConnectAcpOptions = {
          cwd: workspace,
          env: run === undefined ? this.options.environment : {
            ...this.options.environment, MADARCH_API_URL: run.url, MADARCH_RUN_TOKEN: run.token,
            MADARCH_RUN_ID: run.runId, MADARCH_UNIT_ID: run.unitId,
          },
          ...(run === undefined ? {} : { fillSandbox: true, exactEnv: true }),
          ...(acpReadFiles ? { files: {
            readTextFile: async (params) => {
              this.options.onActivity?.(unitId);
              // The file read is a tool call of the turn, counted before it runs: a turn that reads without ever
              // committing a batch is the loop the breaker exists for, and a denied read is a refusal it counts too.
              this.countToolCall('read_file');
              checkSession(params.sessionId);
              if ((params.line != null && (!Number.isInteger(params.line) || params.line < 1)) || (params.limit != null && (!Number.isInteger(params.limit) || params.limit < 1))) throw new Error(`${WHERE}: line and limit must be positive integers`);
              const name = virtualPath(params.path);
              const source = byPath.get(name);
              if (source === undefined) {
                this.refusedToolCall('read_file', params, `${WHERE}: graph read denied for ${name}`);
                throw new Error(`${WHERE}: graph read denied for ${name}`);
              }
              // The text is the blob the graph names, read by the host through the git plugin (decision 0037): the agent
              // and the page share one read path, and neither reads a working copy.
              const { file, repository, path } = source;
              const fact = this.options.readFileFact === undefined
                ? { value: await this.graph.value(file.kind, file.key, roles.blob, file.keyEdges) }
                : await this.options.readFileFact(file, roles.blob);
              const blob = fact.value;
              if (typeof blob !== 'string' || blob === '') {
                this.refusedToolCall('read_file', params, `${WHERE}: graph file ${name} holds no blob id, and a file's text is read by its blob`);
                throw new Error(`${WHERE}: graph file ${name} holds no blob id, and a file's text is read by its blob`);
              }
              if (this.options.readFile === undefined) throw new Error(`${WHERE}: this host answers no blob read, and a file's text is read through the host`);
              log.debug('plugin agent file read', { unitId, path: name, blob });
              const content = await this.readAgentFile(repository, blob, params.line ?? undefined, params.limit ?? undefined);
              this.options.journal?.toolResult('read_file', 'completed', fact.assertionUid);
              // Which file the unit opened, and how much it was shown, is the record's own answer to «what did it do».
              exchange?.fileOpen({
                repository, path,
                ...(params.line == null ? {} : { line: params.line }), ...(params.limit == null ? {} : { limit: params.limit }),
                bytes: Buffer.byteLength(content, 'utf8'),
              });
              return { content };
            },
          } } : {}),
          onRefused: (refusal) => {
            this.options.onActivity?.(unitId);
            // The bridge counted this read when it ran it, and counted its refusal too: the ACP layer's report of the same
            // refusal is not a second failure (review ALX-2214).
            if (acpReadFiles && refusal.method === 'fs/read_text_file') {
              log.warn('plugin agent tool refused', { unitId, method: refusal.method });
              return;
            }
            // A method this client does not serve is a tool call the turn made — it moves the whole and the idle series —
            // and its refusal is a signature the breaker counts: an agent that keeps asking for a method madarch never
            // answers is a loop of refusals, not progress (review ALX-2214: permission and terminal refusals count too).
            this.countToolCall(refusal.method);
            this.refusedToolCall(refusal.method, refusal.params, refusal.message);
            log.warn('plugin agent tool refused', { unitId, method: refusal.method });
          },
          onUpdate: (update) => {
            this.options.onActivity?.(unitId);
            log.debug('plugin agent update', { unitId, kind: update.kind });
            exchange?.step(update);
            if (update.kind === 'message' && update.text !== undefined) recovery?.heard(update.text);
            // The agent's last complete plan replaces the previous one; its words never enter the journal, only the
            // position, the state and — when they match exactly — one of the engine's own static categories.
            if (update.kind === 'plan') this.options.journal?.planOf((update.raw as { entries?: unknown } | null)?.entries);
            // The breaker may trip on a tool answer the agent has already seen: the turn ends now rather than after the
            // agent's next answer, and its abort is the same bounded cancel an aborted turn takes.
            if (this.options.breaker?.stop() !== undefined && !controller.signal.aborted) controller.abort();
          },
        };
        const open = async () => {
          connection = await this.options.connect(this.options.adapter, connectOptions);
          this.connections.add(connection);
          if (this.paused) connection.freeze?.();
          if (this.closed) throw new Error(`${WHERE}: bridge closed during runner startup`);
          await connection.initialize();
          controller.signal.throwIfAborted();
          const restoring = recovery;
          const saved = restoring?.sessionId;
          if (restoring !== undefined && saved !== undefined) {
            sessionId = saved;
            try {
              if (connection.loadSession === undefined) {
                const diagnostic = `${WHERE}: session/load: the connection does not offer session loading`;
                throw new AcpSessionOpenError(diagnostic, diagnostic);
              }
              return await connection.loadSession(saved, sessionOptions);
            } catch (error) {
              if (error instanceof AcpConnectionLost || error instanceof AcpRateLimit || controller.signal.aborted) throw error;
              const diagnostic = `${WHERE}: session/load: the adapter could not load the saved session`;
              return restoring.contextLost(error instanceof AcpSessionOpenError ? error : new AcpSessionOpenError(diagnostic, diagnostic));
            }
          }
          const session = await connection.newSession(sessionOptions);
          sessionId = session.sessionId;
          for (const kind of ['model', 'reasoning'] as const) {
            const wanted = this.options.preferences?.[kind];
            if (wanted === undefined) continue;
            const choice = choicesOf(session)[kind];
            if (choice === null || !choice.values.some((value) => value.value === wanted)) throw new Error(`${WHERE}: agent does not offer ${kind} ${wanted}`);
            if (choice.configId === null) await session.setModel(wanted);
            else await session.setConfigOption(choice.configId, wanted);
          }
          if (this.options.reasoningUnavailable === true && choicesOf(session).reasoning !== null) {
            throw new Error(`${WHERE}: the selected model offers reasoning settings. Prepare the fill again with a reasoning choice.`);
          }
          recovery?.opened(session.sessionId);
          return session;
        };
        const meter = this.options.meter;
        const checkBounds = (): void => {
          controller.signal.throwIfAborted();
          const over = meter?.overBudget();
          if (over !== undefined) throw new UnitBoundStop('tokens', over.message);
          const cut = this.options.breaker?.stop();
          if (cut !== undefined) throw new UnitBoundStop(cut.bound === 'budget-pause' ? 'pause' : 'loop', cut.message);
        };
        const runPrompt = async () => {
          for (;;) {
            checkBounds();
            this.options.onTurnStarted?.();
            await recovery?.ready(controller.signal);
            checkBounds();
            try {
              const resumedSession = recovery?.sessionId !== undefined;
              const session = await open();
              checkBounds();
              const model = session.modelState();
              exchange?.setSession(session.sessionId, model.effective);
              const text = recovery?.promptStarted === true && session.replayedPrompt !== false
                ? 'Continue the admitted task from the restored session. Check the current graph and finish the submission.'
                : prompt;
              const notice = [meter?.wrapNotice(), this.options.notice?.()].filter((one): one is string => one !== undefined).join('\n\n');
              const asked = notice === '' ? text : `${text}\n\n${notice}`;
              recovery?.startingPrompt();
              promptSent = true;
              const pending = meter?.runTurn(session, asked, {
                model, sessionIdentity: meterIdentity, sessionId: session.sessionId, resumedSession, signal: controller.signal,
                ...(this.options.adapter.usageAccounting === undefined ? {} : { accounting: this.options.adapter.usageAccounting }),
              });
              if (pending !== undefined) this.metering.add(pending);
              const turn = pending === undefined ? undefined : await pending.finally(() => this.metering.delete(pending));
              const answer = turn?.result ?? await session.prompt(asked, { signal: controller.signal });
              return { session, model, answer, stop: turn?.stop ?? meter?.stop() };
            } catch (error) {
              checkBounds();
              if (recovery === undefined || !(error instanceof AcpConnectionLost || error instanceof AcpRateLimit)) throw error;
              await disconnect();
              if (error instanceof AcpRateLimit) {
                recovery.rateLimited(error.retryAfterMs);
              } else {
                recovery.restarting();
              }
            }
          }
        };
        const turn = await runPrompt().catch(async error => {
          const cut = this.options.breaker?.stop();
          if (collect === undefined || !promptSent || (!(error instanceof AcpConnectionLost) && !(error instanceof UnitBoundStop) && !controller.signal.aborted)) throw error;
          exchange?.cancelled();
          const submitted = await settle('interrupted', '', false, cut?.message ?? (error instanceof Error ? error.message : String(error)));
          if (submitted.vertices.length + submitted.edges.length === 0) {
            if (cut !== undefined) throw new UnitBoundStop(cut.bound === 'budget-pause' ? 'pause' : 'loop', cut.message);
            throw error;
          }
          completed = true;
          return { submitted } as const;
        });
        if ('submitted' in turn) {
          const { submitted } = turn;
          return { unitId, vertices: [...submitted.vertices], edges: [...submitted.edges], removals: [],
            problems: [...submitted.problems], end: submitted.end! };
        }
        const { session, model, answer, stop } = turn;
        const usage = session.usage();
        exchange?.answer(answer.text, answer.stopReason);
        exchange?.setUsage(usage);
        // The breaker's stop is the turn's terminal reason: it is typed, it names the call that crossed, and the unit
        // ends with it — an abort this bridge made for the breaker is not an anonymous cancellation.
        const loopStop = this.options.breaker?.stop();
        if (collect === undefined && loopStop !== undefined) { exchange?.cancelled(); throw new UnitBoundStop(loopStop.bound === 'budget-pause' ? 'pause' : 'loop', loopStop.message); }
        if (collect === undefined && (controller.signal.aborted || this.closed)) { exchange?.cancelled(); throw new Error(`${WHERE}: agent turn cancelled`); }
        if (collect === undefined && answer.stopReason !== 'end_turn' && stop === undefined) throw new UnitBoundStop('answer', `${WHERE}: agent ended with ${answer.stopReason}; the unit is not retried on an answer the engine cannot take`);
        span.setAttribute('madarch.agent.model', model.effective ?? 'not reported');
        span.setAttribute('madarch.agent.model.requested', model.requested ?? '');
        span.setAttribute('madarch.agent.model.confirmed', model.confirmed ?? '');
        span.setAttribute('madarch.agent.model.reported', model.reported ?? '');
        span.setAttribute('madarch.agent.session', session.sessionId);
        span.setAttribute('madarch.agent.usage_reported', usage.reported);
        if (usage.totalTokens !== undefined) span.setAttribute('madarch.agent.tokens', usage.totalTokens);
        if (usage.inputTokens !== undefined) span.setAttribute('madarch.agent.inputTokens', usage.inputTokens);
        if (usage.outputTokens !== undefined) span.setAttribute('madarch.agent.outputTokens', usage.outputTokens);
        this.options.onSession?.({ unitId, agentId: this.options.adapter.id, sessionId: session.sessionId, model: model.effective, modelState: model, usage: session.usage() });
        /** A stop ends the unit where the answer cannot be used: it is the bound's reason, and the run does not retry it. */
        const unusable = (reason: string): UnitBoundStop => stop === undefined
          ? new UnitBoundStop('answer', `${WHERE}: ${reason}`)
          : new UnitBoundStop('tokens', `${stop.message}; ${reason}`);
        // A turn with no usable facts must report usage and a coverage marker.
        const submitted = collect === undefined ? this.options.readSubmission?.() :
          await settle(controller.signal.aborted ? 'cancelled' : answer.stopReason, answer.text, usage.reported, loopStop?.message ?? stop?.message);
        if (submitted === undefined) throw unusable('this host gives the unit no submission, so no answer of its agent can be taken');
        if (collect !== undefined && submitted.vertices.length + submitted.edges.length === 0) {
          if (loopStop !== undefined) throw new UnitBoundStop(loopStop.bound === 'budget-pause' ? 'pause' : 'loop', loopStop.message);
          controller.signal.throwIfAborted();
          // The fill owns token settlement because a retry can have receipts from an earlier attempt in this generation.
          if (stop === undefined && answer.stopReason !== 'end_turn') throw unusable(`ACP stopped with ${answer.stopReason}.`);
        }
        if (submitted.end === undefined) {
          throw unusable(submitted.vertices.length + submitted.edges.length === 0
            ? 'the agent submitted no facts and no result status'
            : 'the result has no coverage status');
        }
        const result: unknown = {
          unitId,
          vertices: [...submitted.vertices],
          edges: [...submitted.edges],
          removals: [...submitted.removals],
          problems: [...submitted.problems],
          end: submitted.end,
        };
        if (!Value.Check(AgentExtraction, result)) throw unusable(`invalid agent result: ${[...Value.Errors(AgentExtraction, result)][0]?.message}`);
        const whole = validateUnitResult(this.outputs, result);
        if (!whole.ok) throw unusable(whole.refusal.message);
        if (submitted.dropped.length > 0) log.warn('plugin agent entries left out', { unitId, leftOut: submitted.dropped.length, of: `${String(submitted.vertices.length + submitted.edges.length + submitted.dropped.length)} entries` });
        completed = true;
        log.info('plugin agent result validated', { unitId, vertices: submitted.vertices.length, edges: submitted.edges.length, leftOut: submitted.dropped.length });
        return result;
      } catch (error) {
        const cut = this.options.breaker?.stop();
        if (cut !== undefined || controller.signal.aborted) exchange?.cancelled();
        else exchange?.failed(error instanceof AcpSessionOpenError ? error.diagnostic
          : error instanceof AgentFactTurnFailure ? error.message : 'The agent turn failed. See the run journal for the failure.');
        if (collectFacts === undefined && cut !== undefined && !(error instanceof UnitBoundStop)) {
          throw new UnitBoundStop(cut.bound === 'budget-pause' ? 'pause' : 'loop', cut.message);
        }
        if (error instanceof AcpSessionOpenError && !controller.signal.aborted) {
          const adapter = this.options.adapter.id;
          const model = this.options.preferences?.model ?? (adapter === 'omp' ? this.options.environment?.MADARCH_FILL_MODEL?.trim() : undefined);
          const selection = model ? ` for model ${JSON.stringify(model)}` : ' with its default model';
          if (recovery?.sessionId !== undefined) {
            throw new UnitBoundStop('answer', `${WHERE}: ACP context could not be restored with ${adapter}${selection}. See the agent exchange for details.`);
          }
          throw new Error(`${WHERE}: Could not open an ACP session with ${adapter}${selection}. Check the adapter model and sign-in settings, then retry. See the agent exchange for details.`);
        }
        throw error;
      } finally {
        this.turns.delete(controller);
        try {
          exchange?.finish();
        } finally {
          try { await disconnect(); }
          finally { this.activeUnits.delete(unitId); }
          if (completed || recovery?.sessionId === undefined) recovery?.clear();
          if (workspace !== undefined && recovery === undefined) removeWorkspace(workspace);
        }
      }
    });
  }

  /** Counts one tool call before it runs, and cuts the turn when the breaker says the call may not run. */
  private countToolCall(tool: string): void {
    const verdict = this.options.breaker?.beforeToolCall(tool);
    if (verdict !== undefined && !verdict.allowed) throw new UnitBoundStop(verdict.stop!.bound === 'budget-pause' ? 'pause' : 'loop', verdict.stop!.message);
  }

  /** Counts one refused tool call's answer: two refusals of the same kind at unchanged inputs are a series the cut ends. */
  private refusedToolCall(tool: string, args: unknown, message: string): void {
    const verdict = this.options.breaker?.afterToolCall(tool, args, { isError: true, message });
    if (verdict !== undefined && !verdict.allowed) throw new UnitBoundStop('loop', verdict.stop!.message);
  }

  /** One file's text for the agent, read in a span of its own: the host answers it by the blob's id. */
  private async readAgentFile(repository: string, blob: string, from?: number, limit?: number): Promise<string> {
    const span = startSpan('plugin.agent.file', { 'madarch.plugin': 'agent' });
    try {
      return await this.options.readFile!({ repository, blob, ...(from === undefined ? {} : { from }), ...(limit === undefined ? {} : { limit }) });
    } finally { span.end(); }
  }

  /** Aborts every agent turn in flight: the run's spend bound cuts its turn with the session's bounded close. */
  abortTurns(): void {
    for (const turn of this.turns) turn.abort();
  }

  pause(): void {
    this.paused = true;
    for (const connection of this.connections) connection.freeze?.();
  }

  resume(): void {
    this.paused = false;
    for (const connection of this.connections) connection.thaw?.();
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const connection of this.connections) connection.thaw?.();
    for (const turn of this.turns) turn.abort();
    await Promise.allSettled(this.metering);
    await Promise.all([...this.connections].map(async (connection) => await connection.close()));
    this.connections.clear();
  }
}

/** Removes one agent's scratch workspace, in a span of its own: the conversation has ended and its files go with it. */
function removeWorkspace(folder: string): void {
  const span = startSpan('plugin.agent.workspace', {});
  try { rmSync(folder, { recursive: true, force: true }); } finally { span.end(); }
}
