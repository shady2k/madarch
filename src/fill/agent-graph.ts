/**
 * The server a fill's agent session is given (owner's decision, 2026-11-15): madarch's own graph reads over the Model
 * Context Protocol, one per tool call, so the agent chooses what it reads instead of being handed a list of files.
 * The reads themselves are the graph store's own (`src/graph/agent-reads.ts`); this module only speaks the protocol.
 */
import { randomUUID } from 'node:crypto';
import { answerUnitMcpMessage } from './unit-mcp.js';
import { runningVersion } from '../product/version.js';
import { AGENT_GRAPH_TOOLS, callAgentGraphTool, type AgentGraphSource } from '../graph/agent-reads.js';
import { SUBMIT_RESULT_TOOL, SUBMISSION_MESSAGE_BYTES } from './agent-submit.js';
import type { AcpMcpServer } from './acp.js';
import type { UnitToolAnswer } from '../mcp/types.js';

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

/**
 * Starts the server the agent's session is given and answers `close` with it stopped. It speaks the protocol's
 * streamable HTTP transport with one JSON answer per POST, as the hand-written unit server speaks it: the client's
 * `initialize`, its `tools/list` and its `tools/call`, answered by the same code that answers them over stdio.
 */
export function startAgentGraphMcp(source: AgentGraphSource, options: { readonly notice?: () => string | undefined; readonly submit?: AgentGraphSubmit } = {}): { readonly server: AcpMcpServer; close(): Promise<void> } {
  // The tool list is the reads, and `submit_result` when the unit's own writer stands behind it: a server given no
  // submission offers none, so an agent is never told of a tool this turn cannot answer.
  const tools = options.submit === undefined ? AGENT_GRAPH_TOOLS : [...AGENT_GRAPH_TOOLS, SUBMIT_RESULT_TOOL];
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
        call: async (tool, args) => {
          const held = tool === SUBMIT_RESULT_TOOL.name && options.submit !== undefined
            ? await options.submit(args)
            : await callAgentGraphTool(source, tool, args);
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
