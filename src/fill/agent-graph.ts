import type { AgentGraphReadSink, AgentGraphTextRead } from './agent-exchange.js';
import { sharedGraphRead } from '../graph/shared-reads.js';
import { READ_NOTE_BYTES, readError, readFailure } from '../graph/read-response.js';
import type { AgentPhaseRecorder } from './agent-phase.js';
import { observeAttemptCommand, startFillRunHttp, type FillRunEndpoint } from './run-http.js';
import type { TurnBreaker, TurnBreakerStop } from './turn-breaker.js';
import { Hono } from 'hono';
import { withSpan } from '../obs/trace.js';
import type { GraphReadOwner } from '../graph/shared-read-snapshot.js';
import type { AgentSourceReads } from '../plugin/agent-source.js';
import { mountOperations, operationResponse } from '../server/operations.js';
import { failure } from '../operations/contract.js';
import { pinnedTextProjection } from '../knowledge/product-graph-read.js';
import type { PinnedTextScope } from '../knowledge/pinned-text-read.js';
import type { PinnedTextBuildJob } from '../knowledge/pinned-text-build.js';
import { fillCommands } from './commands/dispatch.js';
import type { FillCommandPort } from './commands/port.js';
import type { UnitToolAnswer } from './commands/types.js';

export interface AgentGraphSource {
  readonly owner: GraphReadOwner;
  readonly folder: string;
  readonly reads?: AgentSourceReads;
  readonly onSourceRead?: (ask: Parameters<AgentSourceReads['readText']>[0]) => Promise<void>;
}

/** Serve the graph and submission capabilities scoped to this fill attempt. */
export function startAgentGraph(source: AgentGraphSource, options: {
  readonly runId: string;
  readonly commands?: FillCommandPort;
  readonly pinnedText?: PinnedTextScope;
  readonly requestPinnedText?: (job: PinnedTextBuildJob) => Promise<void>;
  readonly permitsPath?: (path: string) => boolean;
  readonly pinnedCommit?: (repository: string) => string | undefined;
  readonly signal?: AbortSignal;
  readonly notice?: () => string | undefined;
  readonly breaker?: TurnBreaker;
  readonly onTrip?: (stop: TurnBreakerStop) => void;
  /**
   * A call this server answered, told to the turn's journal (madarch-47vw.1): the tool is the name of a tool madarch
   * itself offers, never the agent's own title for the call, and `isError` is the refusal the host read from the answer.
   */
  readonly onToolCall?: (tool: string, isError: boolean) => void;
  /**
   * The bytes of one answer this server returned (madarch-hud54): what the agent read joins its context, and the meter
   * prices that context as the input each later request re-sends.
   */
  readonly onToolAnswer?: (bytes: number) => void;
  /**
   * A `graph text` read this server answered: the entity and field it took, the line range and the bytes of text. The
   * turn's exchange records it as a read, so a panel that counts what the agent read does not say "no file opened" while
   * the agent read documents through the graph (ALX-3124).
   */
  readonly onTextRead?: AgentGraphReadSink['tell'];
  readonly phases?: AgentPhaseRecorder;
}): { readonly endpoint: FillRunEndpoint; readonly workspaceGuide: string; close(): Promise<void> } {
  const commands = options.commands === undefined ? undefined : fillCommands(options.commands);
  const shared = sharedGraphRead({
    owner: source.owner, folder: source.folder, scope: source.reads?.identity, note: options.notice !== undefined,
    readPinned: source.reads?.readText, onPinnedRead: source.onSourceRead, pinnedCommit: options.pinnedCommit,
    ...(options.pinnedText === undefined || options.pinnedCommit === undefined ? {} :
      pinnedTextProjection(() => options.pinnedText!, options.requestPinnedText, {
        commit: options.pinnedCommit, permitsPath: options.permitsPath,
      })),
  });
  function stopped(message: string): UnitToolAnswer {
    return readFailure(readError('TURN_CUT', message, 'Start a new authorized fill turn.'));
  }
  async function invoke(tool: string, args: unknown, call: () => Promise<UnitToolAnswer>): Promise<UnitToolAnswer> {
    const breaker = options.breaker;
    const verdict = breaker?.beforeToolCall(tool);
    if (verdict !== undefined && !verdict.allowed) {
      // The breaker crossed before this call could run: the tool has no authority, and the answer says why in the
      // words of the stop. The read does not run, so a tripped turn cannot keep reading while it is being closed.
      options.onTrip?.(verdict.stop!);
      return stopped(verdict.stop!.message);
    }
    let held: { readonly answer: unknown; readonly isError: boolean };
    try {
      // Dispatch only through the read scope and submission port for this attempt.
      held = await call();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const answer = breaker?.afterToolCall(tool, args, { isError: true, message });
      if (answer !== undefined && !answer.allowed) options.onTrip?.(answer.stop!);
      throw error;
    }
    options.onToolCall?.(tool, held.isError);
    if (options.onToolAnswer !== undefined && held.answer !== undefined) {
      const bytes = Buffer.byteLength(JSON.stringify(held.answer));
      if (bytes > 0) options.onToolAnswer(bytes);
    }
    if (!held.isError && options.onTextRead !== undefined) recordTextRead(options.onTextRead, tool, held.answer);
    const message = refusalWordsOf(held.answer);
    const answer = breaker?.afterToolCall(tool, args, { isError: held.isError, ...(message === undefined ? {} : { message }) });
    if (answer !== undefined && !answer.allowed) {
      options.onTrip?.(answer.stop!);
      return stopped(answer.stop!.message);
    }
    // The fill's wrap notice rides every tool answer once a token bound is four fifths spent: the agent reads it
    // where it looks, and finishes with what it has (owner's decision, 2026-11-15).
    const note = options.notice?.();
    return note === undefined ? held : {
      ...held, note: Buffer.byteLength(note) > READ_NOTE_BYTES
        ? 'The fill limit is approaching. Finish with the evidence you have.' : note,
    };
  }
  const app = new Hono();
  mountOperations(app, { audience: 'attempt', permissions: ['read', 'discover'], read: async () => shared.validated, invoke }, undefined,
    options.phases === undefined ? undefined : (entry, request, respond) =>
      observeAttemptCommand(options.phases, request, entry.http!.path.slice(1), entry.tool ?? entry.id, respond));
  app.notFound(context => observeAttemptCommand(options.phases, context.req.raw, 'unknown-operation', 'unknown_operation',
    async () => operationResponse(await invoke('unknown_operation', { path: context.req.path },
      async () => failure('OPERATION_UNAVAILABLE', 'There is no operation at this address.')))));

  const http = startFillRunHttp(options.runId, options.signal, async (tool, args, inputError) => {
    if (tool === 'describe' && inputError === undefined) return { answer: { data: commands?.definitions ?? [] }, isError: false };
    return await invoke(tool, args, async () => {
      if (inputError !== undefined) return readFailure(readError('INVALID_ARGUMENT', inputError, 'Pass one JSON object on standard input.'));
      return commands === undefined
        ? readFailure(readError('INVALID_ARGUMENT', 'This fill attempt has no write commands.', 'Use madarch graph to read evidence.'))
        : await commands.call(tool, args);
    });
  }, {
    ...(options.phases === undefined ? {} : { phases: options.phases }),
    api: request => withSpan('fill.operation.request', {}, () => app.fetch(request)),
  });
  const workspaceGuide = [
    'Read the graph and pinned source with madarch graph. Run madarch describe --json for the exact operations.',
    'Start with madarch graph search "payments" --json. Run madarch graph --help for all subcommands.',
    'Run madarch fill describe --json to see the exact requests this attempt accepts.',
    'State the unit’s end with madarch fill finish, even if the result is partial.',
  ].join('\n');
  return { endpoint: { url: http.url, token: http.token }, close: http.close, workspaceGuide };
}

/** Record the entity, field, range and bytes of a successful graph text read. */
export function recordTextRead(tell: AgentGraphReadSink['tell'], tool: string, answer: unknown): void {
  if (tool !== 'read_text' || tell === undefined || answer === null || typeof answer !== 'object') return;
  const { data } = answer as { data?: {
    ref: { uid: string }; kind: string; label: string; field: string; text: string; range: { lineStart: number; lineEnd: number };
    source?: AgentGraphTextRead['source'];
  } };
  if (data === undefined) return;
  tell({ kind: data.kind, key: data.ref.uid, field: data.field,
    ...data.range, label: data.label, ...(data.source === undefined ? {} : { source: data.source }), bytes: Buffer.byteLength(data.text, 'utf8') });
}

/** The words of a tool's own refusal, as its answer carries them; undefined when the answer is no refusal. */
function refusalWordsOf(answer: unknown): string | undefined {
  if (answer === null || typeof answer !== 'object') return undefined;
  const error = (answer as { error?: unknown }).error;
  if (error === null || typeof error !== 'object') return undefined;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' ? message : undefined;
}
