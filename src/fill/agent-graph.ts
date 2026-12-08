/**
 * The server a fill's agent session is given (owner's decision, 2026-11-15): madarch's own graph reads over the Model
 * Context Protocol, one per tool call, so the agent chooses what it reads instead of being handed a list of files.
 * The reads themselves are the graph store's own (`src/graph/agent-reads.ts`); this module only speaks the protocol.
 */
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { answerUnitMcpMessage } from './unit-mcp.js';
import type { TurnBreaker, TurnBreakerStop } from './turn-breaker.js';
import { runningVersion } from '../product/version.js';
import { AGENT_GRAPH_TOOLS, callAgentGraphTool, type AgentGraphSource } from '../graph/agent-reads.js';
import { SUBMIT_RESULT_TOOL, SUBMISSION_MESSAGE_BYTES } from './agent-submit.js';
import type { AcpMcpServer } from './acp.js';
import { AGENT_QUESTION_TEXT, type AgentQuestionReason } from '../graph/agent-journal-contract.js';
import type { McpToolDefinition, UnitToolAnswer } from '../mcp/types.js';

/**
 * How long one body of the agent's MCP server may be: the plugin protocol's own message bound, which is what one
 * `submit_result` batch is measured against (`SUBMISSION_MESSAGE_BYTES` in `src/fill/agent-submit.ts`). A graph read is
 * a GraphQL operation and a key and stays far below it; a batch of facts is what needs the room.
 */
const MAX_BODY_BYTES = SUBMISSION_MESSAGE_BYTES;

/** What one turn's submission answers: the facts of its unit, committed batch by batch (see `src/fill/agent-submit.ts`). */
export interface AgentGraphSubmit {
  (input: unknown): Promise<UnitToolAnswer>;
}

const OPEN_QUESTION_TOOL: McpToolDefinition = {
  name: 'open_question',
  description: 'Opens a question for a person about an entity in this unit’s output scope. Returns the question UID.',
  inputSchema: {
    type: 'object',
    properties: {
      targetUid: { type: 'string', format: 'uuid' },
      reason: { type: 'string', enum: Object.keys(AGENT_QUESTION_TEXT) },
    },
    required: ['targetUid', 'reason'],
    additionalProperties: false,
  },
};

function questionRefusal(message: string): UnitToolAnswer {
  return { answer: { error: { code: 'refused', message } }, isError: true };
}

const uidArgument = z.uuid();

type OpenQuestion = (targetUid: string, reason: AgentQuestionReason) => Promise<string | undefined>;

async function openQuestion(write: OpenQuestion, input: unknown): Promise<UnitToolAnswer> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return questionRefusal('open_question requires targetUid and reason');
  const { targetUid, reason } = input as Record<string, unknown>;
  const uid = uidArgument.safeParse(targetUid);
  if (Object.keys(input).length !== 2 || !uid.success ||
    typeof reason !== 'string' || !Object.hasOwn(AGENT_QUESTION_TEXT, reason)) {
    return questionRefusal('open_question requires a target UID and reason confirm_fact or clarify_scope');
  }
  try {
    const questionUid = await write(uid.data.toLowerCase(), reason as AgentQuestionReason);
    return questionUid === undefined
      ? questionRefusal('the target is unavailable in this unit’s output scope')
      : { answer: { uid: questionUid }, isError: false };
  } catch {
    return questionRefusal('the active unit could not open the question');
  }
}

/**
 * Starts the server the agent's session is given and answers `close` with it stopped. It speaks the protocol's
 * streamable HTTP transport with one JSON answer per POST, as the hand-written unit server speaks it: the client's
 * `initialize`, its `tools/list` and its `tools/call`, answered by the same code that answers them over stdio.
 *
 * Every `tools/call` is counted by the turn's breaker **before** it is dispatched, its refusal included
 * (`src/fill/turn-breaker.ts`): once the breaker trips, this server has no tool authority — the call is answered as a
 * refusal that names the stop, and no read runs behind it. `onTrip` is told the stop at the same moment, so the caller
 * aborts the ACP turn instead of waiting for the agent to stop asking.
 */
export function startAgentGraphMcp(source: AgentGraphSource, options: {
  readonly notice?: () => string | undefined;
  readonly submit?: AgentGraphSubmit;
  readonly openQuestion?: OpenQuestion;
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
  readonly onTextRead?: (read: { readonly kind: string; readonly key: string; readonly field: string; readonly lineStart: number; readonly lineEnd: number; readonly bytes: number }) => void;
} = {}): { readonly server: Extract<AcpMcpServer, { url: string }>; close(): Promise<void> } {
  // The tool list is the reads, and `submit_result` when the unit's own writer stands behind it: a server given no
  // submission offers none, so an agent is never told of a tool this turn cannot answer.
  const tools = [
    ...AGENT_GRAPH_TOOLS,
    ...(options.submit === undefined ? [] : [SUBMIT_RESULT_TOOL]),
    ...(options.openQuestion === undefined ? [] : [OPEN_QUESTION_TOOL]),
  ];
  const token = randomUUID();
  const running = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    maxRequestBodySize: MAX_BODY_BYTES,
    async fetch(request) {
      if (request.headers.get('authorization') !== `Bearer ${token}`) return new Response('unauthorized', { status: 403 });
      if (request.method !== 'POST') return new Response('this server answers POST with one JSON-RPC message; it streams nothing', { status: 405, headers: { allow: 'POST' } });
      let message: unknown;
      try {
        message = await request.json();
      } catch {
        return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'the body is one JSON-RPC message' } });
      }
      if (Array.isArray(message)) return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'this server reads one JSON-RPC message per request, never a batch' } });
      const answered = await answerUnitMcpMessage(message, {
        tools,
        info: { name: 'madarch', version: runningVersion() },
        // A call that names no tool of this server is counted like any other: the turn made it, and its refusal is part
        // of the series the breaker ends (review ALX-2214).
        onUnknownTool: (tool, args) => {
          const breaker = options.breaker;
          const verdict = breaker?.beforeToolCall(tool);
          if (verdict !== undefined && !verdict.allowed) { options.onTrip?.(verdict.stop!); return; }
          const answer = breaker?.afterToolCall(tool, args, { isError: true, message: `${tool} is no tool of this server` });
          if (answer !== undefined && !answer.allowed) options.onTrip?.(answer.stop!);
        },
        call: async (tool, args) => {
          const breaker = options.breaker;
          const verdict = breaker?.beforeToolCall(tool);
          if (verdict !== undefined && !verdict.allowed) {
            // The breaker crossed before this call could run: the tool has no authority, and the answer says why in the
            // words of the stop. The read does not run, so a tripped turn cannot keep reading while it is being closed.
            options.onTrip?.(verdict.stop!);
            return { answer: { error: { code: 'turn-cut', message: verdict.stop!.message } }, isError: true };
          }
          let held: { readonly answer: unknown; readonly isError: boolean };
          try {
            held = tool === SUBMIT_RESULT_TOOL.name && options.submit !== undefined
              ? await options.submit(args)
              : tool === OPEN_QUESTION_TOOL.name && options.openQuestion !== undefined
                ? await openQuestion(options.openQuestion, args)
                : await callAgentGraphTool(source, tool, args);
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
            return { answer: { error: { code: 'turn-cut', message: answer.stop!.message } }, isError: true };
          }
          // The fill's wrap notice rides every tool answer once a token bound is four fifths spent: the agent reads it
          // where it looks, and finishes with what it has (owner's decision, 2026-11-15).
          const note = options.notice?.();
          return note === undefined ? held : { ...held, note };
        },
      });
      if (answered === null) return new Response(null, { status: 202 });
      return Response.json(answered);
    },
  });
  return {
    server: { name: 'madarch', url: `http://127.0.0.1:${String(running.port)}/mcp`, type: 'http', headers: { authorization: `Bearer ${token}` } },
    async close() { await running.stop(true); },
  };
}

/**
 * Tells the turn what one `graph_text` call read: the entity, the field, the line range and the bytes of the text it
 * answered. Any other tool, and an answer that carries no text, is not a read and is left alone.
 */
export function recordTextRead(tell: NonNullable<Parameters<typeof startAgentGraphMcp>[1]>['onTextRead'], tool: string, answer: unknown): void {
  if (tell === undefined || tool !== 'graph_text' || answer === null || typeof answer !== 'object') return;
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
