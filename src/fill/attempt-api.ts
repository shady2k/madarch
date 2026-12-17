import type { AgentGraphReadSink } from './agent-exchange.js';
import { attemptReadContext } from './attempt-read-context.js';
import { READ_NOTE_BYTES, readError, readFailure } from '../graph/read-response.js';
import type { AgentPhaseRecorder } from './agent-phase.js';
import { operationPath } from '../operations/http-values.js';
import { observeAttemptCommand, startFillRunHttp, type FillRunEndpoint } from './attempt-listener.js';
import type { TurnBreaker, TurnBreakerStop } from './turn-breaker.js';
import { Hono } from 'hono';
import { withSpan } from '../obs/trace.js';
import type { GraphReadOwner } from '../graph/shared-read-snapshot.js';
import type { AgentSourceReads } from '../plugin/agent-source.js';
import { mountOperations, operationResponse } from '../server/operations.js';
import { failure } from '../operations/contract.js';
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
  readonly unitId?: string;
  readonly commands?: FillCommandPort;
  readonly submit?: (input: unknown) => Promise<UnitToolAnswer>;
  readonly permitsPath?: (path: string) => boolean;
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
   * A pinned file read this server answered: the entity and field it took, the line range and the bytes of text. The
   * turn's exchange records it as a read, so a panel that counts what the agent read does not say "no file opened" while
   * the agent read pinned documents (ALX-3124).
   */
  readonly onTextRead?: AgentGraphReadSink['tell'];
  readonly phases?: AgentPhaseRecorder;
}): { readonly endpoint: FillRunEndpoint; reads: ReturnType<typeof attemptReadContext>; routes(): readonly { method: string; path: string }[]; close(): Promise<void> } {
  const commands = options.commands === undefined ? undefined : fillCommands(options.commands);
  const attemptReads = attemptReadContext(source, options.permitsPath, options.onTextRead);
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
    const message = refusalWordsOf(held.answer);
    const answer = breaker?.afterToolCall(tool, args, { isError: held.isError, ...(message === undefined ? {} : { message }) });
    if (answer !== undefined && !answer.allowed) {
      if (tool === 'submit') return held;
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
  const unitId = options.unitId ?? options.runId;
  const attempt = { run: options.runId, unit: unitId, commands, submit: options.submit };
  mountOperations(app, {
    audience: 'attempt', permissions: ['discover', 'read', 'submit'], attemptReads,
    invoke, attempt,
  }, undefined, options.phases === undefined ? undefined : (entry, request, respond) =>
    observeAttemptCommand(options.phases, request, entry.path!.slice(1), entry.tool ?? entry.id, respond,
      operationPath(entry.path!, name => encodeURIComponent(attempt[name as 'run' | 'unit']))));
  app.notFound(context => observeAttemptCommand(options.phases, context.req.raw, 'unknown-operation', 'unknown_operation',
    async () => operationResponse(await invoke('unknown_operation', { path: context.req.path },
      async () => failure('OPERATION_UNAVAILABLE', 'There is no operation at this address.')))));
  const http = startFillRunHttp(options.runId, unitId, options.signal,
    request => withSpan('fill.operation.request', {}, () => app.fetch(request)), options.phases);
  return { endpoint: http, close: http.close, reads: attemptReads, routes: () => app.routes };
}

/** The words of a tool's own refusal, as its answer carries them; undefined when the answer is no refusal. */
function refusalWordsOf(answer: unknown): string | undefined {
  if (answer === null || typeof answer !== 'object') return undefined;
  const error = (answer as { error?: unknown }).error;
  if (error === null || typeof error !== 'object') return undefined;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' ? message : undefined;
}
