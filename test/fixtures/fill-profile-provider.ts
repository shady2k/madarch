/** A loopback provider for the native ACP executor gate. It spends no model tokens. */
function stream<T extends { type: string }>(events: T[]): Response {
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } });
}

interface Message {
  role?: string;
  type?: string;
  content?: unknown;
  output?: unknown;
}
interface RequestBody {
  model?: string;
  input?: Message[];
  messages?: Message[];
  tools?: { name: string }[];
}

function codexResponse(body: RequestBody, command: string, prompt: string, id: string): Response {
  const results = body.input?.filter(item => item.type === 'function_call_output') ?? [];
  const user = body.input?.filter(item => item.role === 'user').at(-1);
  const name = body.tools?.find(tool => ['exec_command', 'shell_command'].includes(tool.name))?.name ?? 'exec_command';
  const item = results.length === 0 && JSON.stringify(user ?? null).includes(prompt) ? {
    type: 'function_call', call_id: 'call_fixture', name,
    arguments: JSON.stringify({ [name === 'exec_command' ? 'cmd' : 'command']: command, login: false }),
  } : {
    id: 'msg_fixture', type: 'message', role: 'assistant',
    content: [{ type: 'output_text', text: 'Fixture complete', annotations: [] }],
  };
  return stream([
    { type: 'response.created', response: { id } },
    { type: 'response.output_item.done', item },
    { type: 'response.completed', response: { id, usage: {
      input_tokens: 0, input_tokens_details: null, output_tokens: 0, output_tokens_details: null, total_tokens: 0,
    } } },
  ]);
}

function anthropicResponse(body: RequestBody, command: string, prompt: string, id: string): Response {
  const tool = body.tools?.find(candidate => ['Bash', 'bash'].includes(candidate.name))?.name;
  const hasResult = body.messages?.some(message => Array.isArray(message.content)
    && message.content.some(item => item.type === 'tool_result'));
  const shell = tool !== undefined && !hasResult && JSON.stringify(body.messages ?? []).includes(prompt);
  const usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  return stream([
    { type: 'message_start', message: {
      id, type: 'message', role: 'assistant', model: body.model, content: [], usage, stop_reason: null, stop_sequence: null,
    } },
    { type: 'content_block_start', index: 0, content_block: shell
      ? { type: 'tool_use', id: 'toolu_fixture', name: tool, input: {} }
      : { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: shell
      ? { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'Read the attempt fixture' }) }
      : { type: 'text_delta', text: 'Fixture complete' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: shell ? 'tool_use' : 'end_turn', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ]);
}

export function startFillProfileProvider(command: string, prompt: string) {
  let responded = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method !== 'POST') return new Response(null, { status: 404 });
      if (path === '/v1/messages/count_tokens') return Response.json({ input_tokens: 42 });
      if (path !== '/v1/responses' && path !== '/v1/messages') return new Response(null, { status: 404 });
      const body = await request.json() as RequestBody;
      responded += 1;
      const id = `fixture_${responded}`;
      return path === '/v1/responses' ? codexResponse(body, command, prompt, id) : anthropicResponse(body, command, prompt, id);
    },
  });
  return {
    url: server.url,
    get responses() { return responded; },
    close: () => server.stop(true),
  };
}
