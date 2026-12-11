import type { AgentGraphReadSink, AgentGraphTextRead } from './agent-exchange.js';
import { sharedGraphRead } from '../graph/shared-reads.js';
import { READ_NOTE_BYTES, readError, readFailure } from '../graph/read-response.js';
import type { AgentPhaseRecorder } from './agent-phase.js';
import { startFillRunHttp, type FillRunEndpoint } from './run-http.js';
import type { TurnBreaker, TurnBreakerStop } from './turn-breaker.js';
import { callAgentGraphTool, type AgentGraphSource } from '../graph/agent-reads.js';
import { fillCommands } from './commands/dispatch.js';
import type { FillCommandPort } from './commands/port.js';
import type { UnitToolAnswer } from './commands/types.js';
import { inputSchema } from '../graph/door-contract.js';
import { sharedReadRequests } from '../graph/read-reference-argument.js';

/** Serve the graph and submission capabilities scoped to this fill attempt. */
export function startAgentGraph(source: AgentGraphSource, options: {
  readonly runId: string;
  readonly commands?: FillCommandPort;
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
   * A `graph_text` read this server answered: the entity and field it took, the line range and the bytes of text. The
   * turn's exchange records it as a read, so a panel that counts what the agent read does not say "no file opened" while
   * the agent read documents through the graph (ALX-3124).
   */
  readonly onTextRead?: AgentGraphReadSink['tell'];
  /**
   * The attempt's phase record (ALX-3711): every command the listener answers lands in the run's trace with its phase
   * and the identity of this attempt, and a refusal keeps its argv and standard input for replay. Left out, no
   * phase record is written and the commands answer as they did.
   */
  readonly phases?: AgentPhaseRecorder;
}): { readonly endpoint: FillRunEndpoint; readonly workspaceGuide: string; close(): Promise<void> } {
  const commands = options.commands === undefined ? undefined : fillCommands(options.commands);
  const shared = sharedGraphRead({
    owner: source.owner, folder: source.folder, fill: true, scope: source.reads?.identity, note: options.notice !== undefined,
    readPinned: source.reads?.readText, onPinnedRead: source.onSourceRead, pinnedCommit: options.pinnedCommit,
  });
  const readNames = new Set(Object.keys(sharedReadRequests));
  const definitions = commands?.definitions ?? [];
  const reads = Object.fromEntries(Object.entries(sharedReadRequests).map(([name, entry]) => [name, {
    description: entry.description,
    inputSchema: inputSchema(entry.schema, undefined, false, true),
  }]));
  function stopped(message: string): UnitToolAnswer {
    return readFailure(readError('TURN_CUT', message, 'Start a new authorized fill turn.'));
  }
  const http = startFillRunHttp(options.runId, options.signal, async (command, args, inputError) => {
    const [group, tool = ''] = command.split('/');
    // A declaration request consumes no graph or submission authority.
    if (tool === 'describe' && inputError === undefined) {
      return { answer: { data: group === 'fill' ? definitions : reads }, isError: false };
    }
    async function dispatch(): Promise<UnitToolAnswer> {
      if (inputError !== undefined) {
        return readFailure(readError('INVALID_ARGUMENT', inputError, 'Pass one JSON object on standard input.'));
      }
      if (group === 'graph') {
        if (readNames.has(tool)) return await shared(tool, args);
        if (commands === undefined) return await callAgentGraphTool(source, tool, args);
        return readFailure(readError('INVALID_ARGUMENT', 'The fill does not grant this graph command.', 'Run madarch graph describe.'));
      }
      return commands === undefined
        ? readFailure(readError('INVALID_ARGUMENT', 'This fill attempt has no write commands.', 'Use madarch graph to read evidence.'))
        : await commands.call(tool, args);
    }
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
      held = await dispatch();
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
  }, options.phases === undefined ? {} : { phases: options.phases });
  const workspaceGuide = [
    'Read the graph and pinned source with madarch graph. Run madarch graph describe --json for the exact requests.',
    'Use schema for graph_overview, search for search_entities, show for get_entities, and text for read_text.',
    'Pass one JSON object on standard input, for example: madarch graph search --json <<\'JSON\'',
    '{"query":"payments"}',
    'JSON',
    'Run madarch fill describe --json to see the exact requests this attempt accepts.',
    'State the unit’s end with madarch fill finish, even if the result is partial.',
  ].join('\n');
  return { endpoint: { url: http.url, token: http.token }, close: http.close, workspaceGuide };
}

/**
 * Tells the turn what one `graph_text` call read: the entity, the field, the line range and the bytes of the text it
 * answered. Any other tool, and an answer that carries no text, is not a read and is left alone.
 */
export function recordTextRead(tell: AgentGraphReadSink['tell'], tool: string, answer: unknown): void {
  if (tell === undefined || answer === null || typeof answer !== 'object') return;
  if (tool === 'read_text') {
    const { data } = answer as { data?: {
      ref: { uid: string }; kind: string; label: string; field: string; text: string; range: { lineStart: number; lineEnd: number };
      source?: AgentGraphTextRead['source'];
    } };
    if (data !== undefined) tell({ kind: data.kind, key: data.ref.uid, field: data.field,
      ...data.range, label: data.label, ...(data.source === undefined ? {} : { source: data.source }), bytes: Buffer.byteLength(data.text, 'utf8') });
    return;
  }
  if (tool !== 'graph_text') return;
  const held = answer as { kind?: unknown; key?: unknown; field?: unknown; lineStart?: unknown; lineEnd?: unknown; text?: unknown };
  if (typeof held.kind !== 'string' || typeof held.field !== 'string' || typeof held.text !== 'string') return;
  const { kind, field, text } = held;
  const key = held.key === null || typeof held.key !== 'object' ? '{}' : JSON.stringify(held.key);
  const lineStart = typeof held.lineStart === 'number' ? held.lineStart : 1;
  const lineEnd = typeof held.lineEnd === 'number' ? held.lineEnd : lineStart;
  tell({ kind, key, field, lineStart, lineEnd, bytes: Buffer.byteLength(text, 'utf8') });
}

/** The words of a tool's own refusal, as its answer carries them; undefined when the answer is no refusal. */
function refusalWordsOf(answer: unknown): string | undefined {
  if (answer === null || typeof answer !== 'object') return undefined;
  const error = (answer as { error?: unknown }).error;
  if (error === null || typeof error !== 'object') return undefined;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' ? message : undefined;
}
