import { once, setMaxListeners } from 'node:events';
import { randomUUID } from 'node:crypto';
import { Writable, Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import { withSpan } from '../obs/trace.js';
import { runningVersion } from '../product/version.js';
import type { McpProfile } from './registry.js';
import type { UnitToolAnswer } from './types.js';

interface ServerOptions {
  readonly info?: { readonly name: string; readonly version: string };
  readonly onClientInfo?: (client: { readonly name: string; readonly version: string }) => void;
  readonly aroundCall?: (dispatch: () => Promise<UnitToolAnswer>, name: string, args: unknown) => Promise<UnitToolAnswer>;
  readonly onUnknownTool?: (name: string, args: unknown) => void;
  readonly queue?: CallQueue;
}

function createCallQueue() {
  let pending = Promise.resolve();
  return {
    then<T>(call: () => Promise<T>): Promise<T> {
      const answer = pending.then(call);
      pending = answer.then(() => {}, () => {});
      return answer;
    },
    drain: () => pending,
  };
}
type CallQueue = ReturnType<typeof createCallQueue>;

function toolReply(result: UnitToolAnswer) {
  const content = [{ type: 'text' as const, text: JSON.stringify(result.answer) }];
  if (result.note !== undefined) content.push({ type: 'text' as const, text: result.note });
  return { content, isError: result.isError };
}

/** The SDK owns the wire protocol. A profile owns discovery, instructions and business dispatch. */
function createServer(profile: McpProfile, options: ServerOptions) {
  const server = new Server(options.info ?? { name: 'madarch', version: runningVersion() }, {
    capabilities: { tools: { listChanged: false } },
    instructions: profile.instructions,
  });
  let clientReported = false;
  const reportClient = (): void => {
    if (clientReported) return;
    const client = server.getClientVersion();
    if (client !== undefined) {
      clientReported = true;
      options.onClientInfo?.(client);
    }
  };
  server.oninitialized = reportClient;
  const names = profile.definitions.map(({ name }) => name);
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [...profile.definitions] }));

  // A turn's writes, receipts and breaker checkpoints must be observed in admission order.
  const pending = options.queue ?? createCallQueue();
  server.setRequestHandler(CallToolRequestSchema, (request, { requestId, signal }) => {
    return pending.then(async () => {
      signal.throwIfAborted();
      reportClient();
      const { name, arguments: args } = request.params;
      if (!names.includes(name)) {
        options.onUnknownTool?.(name, args);
        throw new McpError(ErrorCode.InvalidParams, `${JSON.stringify(name)} is no tool of this server: the tools are ${names.join(', ')}`);
      }
      try {
        const dispatch = () => profile.call(name, args, JSON.stringify(requestId));
        const result = await (options.aroundCall === undefined ? dispatch() : options.aroundCall(dispatch, name, args));
        return toolReply(result);
      } catch (error) {
        const correlationId = randomUUID();
        console.error(`MCP tool ${name} failed (reference ${correlationId})`, error);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            error: {
              code: 'INTERNAL', message: `The tool failed. Reference: ${correlationId}`,
              fixHint: 'Give the reference to the host operator.', retryable: false,
            },
          }) }],
          isError: true,
        };
      }
    });
  });
  return { server, drain: pending.drain };
}

export interface McpStreams {
  readonly input?: AsyncIterable<string | Uint8Array>;
  readonly output?: { write(text: string): void };
}

export async function serveMcpStdio(profile: McpProfile<'external'>, options: ServerOptions & McpStreams): Promise<void> {
  const input = options.input === undefined ? process.stdin : Readable.from(options.input, { objectMode: false });
  const output = options.output;
  const stdout = output === undefined ? process.stdout : new Writable({
    write(chunk: Buffer, _encoding, done) {
      try { output.write(chunk.toString('utf8')); done(); }
      catch (error) { done(error as Error); }
    },
  });
  const { server, drain } = createServer(profile, options);
  const transport = new StdioServerTransport(input, stdout);
  // The stdio transport's close event covers SDK shutdown. Its stdin listener does not handle EOF.
  const { promise: finished, resolve, reject } = Promise.withResolvers<void>();
  server.onclose = resolve;
  input.once('end', resolve);
  input.once('error', reject);
  stdout.once('error', reject);
  try {
    await Promise.all([
      withSpan('mcp.stdio.connect', {}, () => server.connect(transport)),
      input.readableEnded ? Promise.resolve() : finished,
    ]);
    await drain();
    // Let the SDK send the replies for work admitted before EOF.
    await setImmediate();
    if (stdout.writableNeedDrain) await once(stdout, 'drain');
  } finally {
    input.off('end', resolve);
    input.off('error', reject);
    stdout.off('error', reject);
    await server.close();
  }
}

export function startMcpHttp(profile: McpProfile<'fill'>, options: ServerOptions & { readonly maxBodyBytes: number; readonly signal?: AbortSignal }) {
  const queue = createCallQueue();
  const turnOptions: ServerOptions = { ...options, queue };
  const sessions = new Map<string, { server: Server; transport: WebStandardStreamableHTTPServerTransport; signal: AbortSignal }>();
  const active = new Set<{ server: Server; transport: WebStandardStreamableHTTPServerTransport; signal: AbortSignal }>();
  const authorization = `Bearer ${randomUUID()}`;
  const running = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 0,
    maxRequestBodySize: options.maxBodyBytes,
    async fetch(request) {
      if (request.headers.get('authorization') !== authorization) return new Response('unauthorized', { status: 403 });
      const url = new URL(request.url);
      const origin = request.headers.get('origin');
      if (request.headers.get('host') !== running.url.host || (origin !== null && origin !== running.url.origin)) {
        return new Response('forbidden host or origin', { status: 403 });
      }
      if (url.pathname !== '/mcp') return new Response(null, { status: 404 });
      const id = request.headers.get('mcp-session-id') || null;
      if (id === null && request.method !== 'POST') {
        const error = (status: number, message: string, headers?: HeadersInit) => Response.json(
          { jsonrpc: '2.0', error: { code: -32000, message }, id: null }, { status, headers },
        );
        if (!['GET', 'DELETE'].includes(request.method)) return error(405, 'Method not allowed.', { Allow: 'GET, POST, DELETE' });
        if (request.method === 'GET' && !request.headers.get('accept')?.includes('text/event-stream')) {
          return error(406, 'Not Acceptable: Client must accept text/event-stream');
        }
        return error(400, 'Bad Request: Mcp-Session-Id header is required');
      }
      let current = id === null ? undefined : sessions.get(id);
      if (id !== null && current === undefined) return Response.json({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null }, { status: 404 });
      if (current === undefined) {
        const { server } = createServer(profile, turnOptions);
        const aborter = new AbortController();
        setMaxListeners(0, aborter.signal);
        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          enableJsonResponse: true,
          maxRequestBodySize: options.maxBodyBytes,
          onsessioninitialized: (sessionId) => { sessions.set(sessionId, current!); },
        });
        current = { server, transport, signal: aborter.signal };
        const owned = current;
        active.add(owned);
        server.onclose = () => {
          aborter.abort();
          active.delete(owned);
          if (transport.sessionId !== undefined) sessions.delete(transport.sessionId);
        };
        await withSpan('mcp.http.connect', {}, () => server.connect(transport));
      }
      const response = current.transport.handleRequest(request);
      if (request.method === 'DELETE' && id !== null) return await response;
      if (current.signal.aborted) return new Response(null, { status: 410 });
      const closed = Promise.withResolvers<Response>();
      const release = (): void => closed.resolve(new Response(null, { status: 410 }));
      current.signal.addEventListener('abort', release, { once: true });
      try { return await Promise.race([response, closed.promise]); }
      finally {
        current.signal.removeEventListener('abort', release);
        if (id === null && current.transport.sessionId === undefined) await current.server.close();
      }
    },
  });
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => closing ??= (async () => {
    options.signal?.removeEventListener('abort', abort);
    const stopped = running.stop(true);
    await Promise.all([...active].map(({ server }) => server.close()));
    await queue.drain();
    await stopped;
  })();
  const abort = (): void => { void close(); };
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted === true) abort();
  return {
    server: { name: 'madarch', url: new URL('/mcp', running.url).href, type: 'http' as const, headers: { authorization } },
    close,
  };
}
