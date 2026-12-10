/**
 * The server a fill's agent session is given (owner's decision, 2026-11-15): madarch's own graph reads over the Model
 * Context Protocol, one per tool call, so the agent chooses what it reads instead of being handed a list of files.
 * The reads themselves are the graph store's own (`src/graph/agent-reads.ts`); this module only speaks the protocol.
 */
import type { AgentGraphReadSink, AgentGraphTextRead } from './agent-exchange.js';
import { sharedGraphRead } from '../mcp/shared-reads.js';
import { READ_NOTE_BYTES, readError, readFailure } from '../mcp/read-response.js';
import { startMcpHttp } from '../mcp/server.js';
import type { TurnBreaker, TurnBreakerStop } from './turn-breaker.js';
import { callAgentGraphTool, type AgentGraphSource } from '../graph/agent-reads.js';
import { SUBMISSION_MESSAGE_BYTES } from './agent-submit.js';
import { fillProfile, type FillCommandPort } from '../mcp/registry.js';
import type { AcpMcpServer } from './acp.js';
import type { UnitToolAnswer } from '../mcp/types.js';

/**
 * How long one body of the agent's MCP server may be: the plugin protocol's own message bound, which is what one
 * fact batch is measured against (`SUBMISSION_MESSAGE_BYTES` in `src/fill/agent-submit.ts`). A graph read is
 * a GraphQL operation and a key and stays far below it; a batch of facts is what needs the room.
 */
const MAX_BODY_BYTES = SUBMISSION_MESSAGE_BYTES;

/**
 * Binds the fill's turn to its graph and submission ports and serves the resulting profile over HTTP.
 *
 * Every `tools/call` is counted by the turn's breaker **before** it is dispatched, its refusal included
 * (`src/fill/turn-breaker.ts`): once the breaker trips, this server has no tool authority — the call is answered as a
 * refusal that names the stop, and no read runs behind it. `onTrip` is told the stop at the same moment, so the caller
 * aborts the ACP turn instead of waiting for the agent to stop asking.
 */
export function startAgentGraphMcp(source: AgentGraphSource, options: {
  readonly readProfile?: 'legacy' | 'shared';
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
   * A `graph_text` read this server answered: the entity and field it took, the line range and the bytes of text. The
   * turn's exchange records it as a read, so a panel that counts what the agent read does not say "no file opened" while
   * the agent read documents through the graph (ALX-3124).
   */
  readonly onTextRead?: AgentGraphReadSink['tell'];
} = {}): { readonly server: Extract<AcpMcpServer, { url: string }>; readonly workspaceGuide: string; close(): Promise<void> } {
  const shared = options.commands !== undefined || options.readProfile === 'shared';
  const profile = fillProfile({
    ...(shared ? { sharedRead: sharedGraphRead({
      owner: source.owner, folder: source.folder, fill: true, scope: source.reads?.identity, note: options.notice !== undefined,
      readPinned: source.reads?.readText, onPinnedRead: source.onSourceRead, pinnedCommit: options.pinnedCommit,
    }) } : {}),
    ...(options.commands === undefined ? {} : { commands: options.commands }),
    graphRead: async (tool, args) => await callAgentGraphTool(source, tool, args),
  });
  function stopped(tool: string, message: string): UnitToolAnswer {
    return profile.tools.some(entry => entry.definition.name === tool && (entry.capability === 'sharedRead' || entry.capability === 'fillCommand'))
      ? readFailure(readError('TURN_CUT', 'The fill turn reached its tool limit.', 'Start a new authorized fill turn.'))
      : { answer: { error: { code: 'turn-cut', message } }, isError: true };
  }
  const http = startMcpHttp(profile, {
    maxBodyBytes: MAX_BODY_BYTES,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    async aroundCall(dispatch, tool, args) {
      const breaker = options.breaker;
      const verdict = breaker?.beforeToolCall(tool);
      if (verdict !== undefined && !verdict.allowed) {
        // The breaker crossed before this call could run: the tool has no authority, and the answer says why in the
        // words of the stop. The read does not run, so a tripped turn cannot keep reading while it is being closed.
        options.onTrip?.(verdict.stop!);
        return stopped(tool, verdict.stop!.message);
      }
      let held: { readonly answer: unknown; readonly isError: boolean };
      try {
        // The SDK handler has refused unknown names. The registry chooses the port for this tool.
        held = await dispatch();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const answer = breaker?.afterToolCall(tool, args, { isError: true, message });
        if (answer !== undefined && !answer.allowed) options.onTrip?.(answer.stop!);
        throw error;
      }
      options.onToolCall?.(tool, held.isError);
      if (!held.isError && options.onTextRead !== undefined) recordTextRead(options.onTextRead, tool, held.answer);
      const message = refusalWordsOf(held.answer);
      const answer = breaker?.afterToolCall(tool, args, { isError: held.isError, ...(message === undefined ? {} : { message }) });
      if (answer !== undefined && !answer.allowed) {
        options.onTrip?.(answer.stop!);
        return stopped(tool, answer.stop!.message);
      }
      // The fill's wrap notice rides every tool answer once a token bound is four fifths spent: the agent reads it
      // where it looks, and finishes with what it has (owner's decision, 2026-11-15).
      const note = options.notice?.();
      return note === undefined ? held : {
        ...held, note: shared && Buffer.byteLength(note) > READ_NOTE_BYTES
          ? 'The fill limit is approaching. Finish with the evidence you have.' : note,
      };
    },
    // A call that names no tool of this server is counted like any other: the turn made it, and its refusal is part
    // of the series the breaker ends (review ALX-2214).
    onUnknownTool: (tool, args) => {
      const breaker = options.breaker;
      const verdict = breaker?.beforeToolCall(tool);
      if (verdict !== undefined && !verdict.allowed) { options.onTrip?.(verdict.stop!); return; }
      const answer = breaker?.afterToolCall(tool, args, { isError: true, message: `${tool} is no tool of this server` });
      if (answer !== undefined && !answer.allowed) options.onTrip?.(answer.stop!);
    },
  });
  const workspaceGuide = [
    '# Fill session workspace',
    'This directory is an isolated session workspace. It contains no repository checkout.',
    `Read the graph, documents and pinned source through the ${http.server.name} MCP server.`,
    options.commands === undefined ? 'Use the tools this session advertises.'
      : 'Publish facts and open questions through the same server when those tools are offered.',
    `Tools: ${profile.definitions.map(tool => tool.name).join(', ')}.`,
    '',
  ].join('\n');
  return { ...http, workspaceGuide };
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
