/**
 * A fake ACP agent for the client's tests: newline-delimited JSON-RPC 2.0 over
 * stdio, hand-written from the protocol rather than built on the library the
 * client uses, so a test proves the client speaks the protocol and not merely
 * that it agrees with itself.
 *
 * Run as `bun acp-fake-agent.ts --scenario <name> [--record <file>]`, where
 * `--record` receives every message the agent was sent, one JSON object per
 * line, for the test to assert on. Each scenario answers `initialize` and
 * `session/new` the same way, and differs in how it runs a prompt turn.
 *
 *   default       thought, two message chunks, a tool call and its update, a
 *                 usage update, then end_turn with a usage report
 *   no-usage      one message chunk, then end_turn with no usage at all
 *   two-turns     each turn reports a larger cumulative total
 *   cancellable   one message chunk, then waits for session/cancel
 *   cancel-error  like cancellable, but answers a cancel with protocol error -32800
 *   auth-required answers session/new with protocol error -32000
 *   no-http-mcp   advertises no MCP transport at all
 *   slow-turn     takes longer than the client's bound before it answers the prompt
 *   helper        starts a long-lived helper process, then waits for a cancel
 *   exit-with-helper starts a long-lived helper, answers initialize, then exits
 *   dies-mid-turn sends a message chunk, then exits without answering
 *   fs-call       asks the client for fs/read_text_file and reports the answer
 *   fs-write-call asks the client for fs/write_text_file and reports the answer
 *   permission    asks the client for permission and reports the outcome
 *   unknown       streams an update kind the protocol's schema does not define
 *   extended      streams a schema-valid update kind madarch does not name
 *   old-protocol  answers initialize with a protocol version the client lacks
 *   no-session-id answers session/new without an id
 *   silent        accepts session/prompt and answers nothing at all, not even a
 *                 session/cancel: the turn is the caller's own to end
 *   deaf          answers initialize and session/new, then stops reading its
 *                 standard input: a prompt larger than a pipe stays unwritten, and
 *                 the cancel behind it is never read either
 *   hang          never answers initialize
 *   late-initialize answers initialize long after the client's bound
 *   crash         writes to standard error and exits 1 before answering
 *   mcp-tools     starts the session's stdio MCP servers as an agent does, speaks
 *                 the Model Context Protocol to the first of them (initialize,
 *                 notifications/initialized, tools/list), and on each prompt calls
 *                 one of its tools and streams the answer back as a message chunk:
 *                 the prompt names the call as JSON (`{"tool":"neighbors",
 *                 "arguments":{"id":"..."}}`), and `neighbors` of the prompt's own
 *                 `id` is the default
 *
 * `--models` adds what a real adapter reports in `session/new`: a `model` option and a `thought_level` option in
 * `configOptions` (and answers `session/set_config_option`, recording the change when `--record` is given), so a test can
 * prove madarch offers exactly what the agent reports and sets exactly what the reader chose. `--models legacy` reports
 * the protocol's earlier `models` form instead (and answers `session/set_model`).
 *
 *   script        follows the steps of `--script <file>`, so a test scripts a unit's
 *                 turns without inventing a prompt format. The file is a JSON object
 *                 `{"byPrompt":[{"matches":"<text in the prompt>","steps":[…]}, …],
 *                 "steps":[…]}`: a prompt matching a `byPrompt` entry runs that entry's
 *                 steps, and every other prompt runs `steps`. A step is one of
 *                 `{"say":"<text>"}` (a message chunk), `{"thought":"<text>"}`,
 *                 `{"usage":{"used":n,"size":m,"cost":{"amount":a,"currency":"USD"}}}` (a
 *                 `usage_update`; the cost, when given, is the session's cumulative cost), `{"call":{"tool":…,
 *                 "arguments":…}}` (a call to the session's first stdio MCP server, its
 *                 answer streamed as a JSON message chunk, the server started on the
 *                 first such step), `{"answer":{…}}` (the object, as a message chunk,
 *                 then `end_turn` with a usage report), `{"end":{"stopReason":…,
 *                 "usage":…}}`, `{"sleep":<milliseconds>}` (nothing for that long, so a walk can see a
 *                 unit in progress) and `{"wait":true}` (nothing further until
 *                 `session/cancel`, which the agent answers as a cancelled turn)
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
};
const scenario = option('scenario') ?? 'default';
const recoveryScenario = scenario.startsWith('recovery-');
let loaded = false;
const record = option('record');
const scriptPath = option('script');
const modelsMode = option('models');
const modelsGiven = argv.includes('--models');
/** The options a session reports: what a real adapter puts in `session/new` when it lets the client choose. */
const chosen: Record<string, string> = { model: 'sonnet', effort: 'medium' };
function modelFields(): Record<string, unknown> {
  if (!modelsGiven) return {};
  if (modelsMode === 'legacy') return { models: { currentModelId: chosen['model'], availableModels: [{ modelId: 'sonnet', name: 'Sonnet 4.6', description: 'Balanced' }, { modelId: 'opus', name: 'Opus 4.7' }] } };
  // Both forms at once, naming different models: the current option is the agent's answer and the earlier form is legacy.
  if (modelsMode === 'both') return { models: { currentModelId: 'legacy-model', availableModels: [] }, ...modelFieldsOfOptions() };
  return modelFieldsOfOptions();
}
/** The current `configOptions` form alone, as a session states it. */
function modelFieldsOfOptions(): Record<string, unknown> {
  return {
    configOptions: [
      { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'ask', options: [{ value: 'ask', name: 'Ask' }] },
      { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: chosen['model'], options: [{ value: 'sonnet', name: 'Sonnet 4.6', description: 'Balanced' }, { value: 'opus', name: 'Opus 4.7' }] },
      { id: 'effort', name: 'Reasoning effort', category: 'thought_level', type: 'select', currentValue: chosen['effort'], options: [{ group: 'levels', name: 'Levels', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }] },
    ],
  };
}

/** One step of a `script` scenario's steps, as the file spells them (`--script <file>`). */
interface ScriptStep {
  sleep?: number;
  say?: string;
  thought?: string;
  usage?: { used?: number; size?: number; cost?: { amount: number; currency: string } };
  /** Announces new config options mid-turn, as an adapter does when it changes the session's own state. */
  config?: unknown[];
  call?: {
    tool?: string; arguments?: unknown;
    /** Test-authored semantic decisions, keyed by fixture question prose, never production ids.
     * The fake reads the current candidate ids and retries once with exactly that set. */
    compareQuestions?: { question: string; same: boolean; reason: string }[];
  };
  answer?: unknown;
  /** Answers the unit contract as if every place the prompt's packet listed had been read: the test's own way of
   *  covering exactly what a unit was shown, which is what a cut member list must not read as a whole scope. */
  answerMembers?: { summary?: string };
  end?: { stopReason?: string; usage?: unknown };
  wait?: boolean;
  /** Asks the client for something it refuses, and says what came back: a file read or write, a permission, a terminal. */
  refused?: 'fs-read' | 'fs-write' | 'permission' | 'terminal';
  /** Ends the agent process with this exit code, without answering: a unit whose session fails mid-turn. */
  exit?: number;
}
interface Script { byPrompt?: { matches?: string; steps?: ScriptStep[] }[]; steps?: ScriptStep[] }
const script: Script | undefined = scriptPath === undefined ? undefined : JSON.parse(readFileSync(scriptPath, 'utf8')) as Script;
const pidFile = option('pid-file');
if (pidFile !== undefined) writeFileSync(pidFile, `${process.pid}\n`);

interface Message { jsonrpc?: string; id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown }

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
function respond(id: number | string | undefined, result: unknown): void {
  send({ jsonrpc: '2.0', id, result });
}
function notify(method: string, params: unknown): void {
  send({ jsonrpc: '2.0', method, params });
}

/** The index of the `}` that closes the object opening at `start`, or -1 when it never closes. */
function balancedEndOf(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth += 1;
    else if (character === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** A request the agent sends the client, answered by the message carrying its id. */
let nextRequestId = 1000;
const pending = new Map<number, (message: Message) => void>();
function ask(method: string, params: unknown): Promise<Message> {
  const id = nextRequestId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send({ jsonrpc: '2.0', id, method, params });
  });
}

/** One stdio MCP server a session was given (`mcpServers` of `session/new`), as this agent starts and speaks to it. */
interface McpServerSpec { name?: string; command?: string; args?: string[]; env?: { name: string; value: string }[]; url?: string; headers?: { name: string; value: string }[] }

/** One answer a tool call came back with, as this agent reads the protocol's result. */
interface McpToolAnswer { text: string; isError: boolean }

interface McpClient {
  readonly tools: readonly string[];
  call(tool: string, argumentsValue: unknown): Promise<McpToolAnswer>;
  stop(): void;
}

/**
 * An HTTP MCP server (the streamable transport, one JSON answer per POST) spoken to with the headers the session
 * handed over: `initialize`, the `notifications/initialized` notification, then `tools/list`.
 */
async function startHttpMcp(server: McpServerSpec): Promise<McpClient> {
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...Object.fromEntries((server.headers ?? []).map((each) => [each.name, each.value])) };
  let nextId = 1;
  const post = async (body: unknown): Promise<Message | undefined> => {
    const response = await fetch(String(server.url), { method: 'POST', headers, body: JSON.stringify(body) });
    if (response.status === 202) return undefined;
    if (!response.ok) throw new Error(`the MCP server answered HTTP ${response.status}`);
    const session = response.headers.get('mcp-session-id');
    if (session !== null) headers['mcp-session-id'] = session;
    return await response.json() as Message;
  };
  const ask = async (method: string, params: unknown): Promise<Message> => {
    const answered = await post({ jsonrpc: '2.0', id: nextId++, method, params });
    if (answered === undefined) throw new Error(`the MCP server answered ${method} with nothing`);
    return answered;
  };
  const initialized = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-agent', version: '1.0.0' } });
  if (initialized.error !== undefined) throw new Error(`the MCP server refused initialize: ${JSON.stringify(initialized.error)}`);
  await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const listed = await ask('tools/list', {});
  if (listed.error !== undefined) throw new Error(`the MCP server refused tools/list: ${JSON.stringify(listed.error)}`);
  const tools = ((listed.result as { tools?: { name?: string }[] } | undefined)?.tools ?? []).map((tool) => String(tool.name));
  return {
    tools,
    async call(tool: string, argumentsValue: unknown): Promise<McpToolAnswer> {
      const answered = await ask('tools/call', { name: tool, arguments: argumentsValue });
      if (answered.error !== undefined) throw new Error(`the MCP server refused tools/call ${tool}: ${JSON.stringify(answered.error)}`);
      const result = answered.result as { content?: { type?: string; text?: string }[]; isError?: boolean } | undefined;
      return { text: (result?.content ?? []).map((block) => String(block.text ?? '')).join(''), isError: result?.isError === true };
    },
    stop: () => undefined,
  };
}

/**
 * A stdio MCP server spoken to the way the specification says (newline-delimited
 * JSON-RPC 2.0): `initialize`, the required `notifications/initialized`, then
 * `tools/list`. Hand-written, like this whole agent, so the server is proved to
 * speak the protocol and not merely to agree with a library.
 */
async function startMcp(servers: readonly McpServerSpec[]): Promise<McpClient> {
  const server = servers.find((each) => typeof each.command === 'string');
  const remote = servers.find((each) => typeof each.url === 'string');
  if (server === undefined && remote !== undefined) return await startHttpMcp(remote);
  if (server === undefined || server.command === undefined) throw new Error(`the session was given no stdio MCP server: ${JSON.stringify(servers)}`);
  const env = Object.fromEntries((server.env ?? []).map((each) => [each.name, each.value]));
  const child = Bun.spawn([server.command, ...(server.args ?? [])], { cwd: process.cwd(), env: { ...process.env, ...env }, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' });
  const pending = new Map<number, (message: Message) => void>();
  let nextId = 1;
  let buffered = '';
  const decoder = new TextDecoder();
  const send = (message: unknown): void => { child.stdin.write(`${JSON.stringify(message)}\n`); child.stdin.flush(); };
  const deliver = (line: string): void => {
    if (line.trim() === '') return;
    const message = JSON.parse(line) as Message;
    if (message.id === undefined) return;
    const settle = pending.get(Number(message.id));
    if (settle !== undefined) { pending.delete(Number(message.id)); settle(message); }
  };
  void (async () => {
    const stream = child.stdout.getReader();
    for (;;) {
      const chunk = await stream.read();
      if (chunk.done) break;
      buffered += decoder.decode(chunk.value, { stream: true });
      let cut = buffered.indexOf('\n');
      while (cut >= 0) { deliver(buffered.slice(0, cut)); buffered = buffered.slice(cut + 1); cut = buffered.indexOf('\n'); }
    }
  })();
  const ask = (method: string, params: unknown): Promise<Message> => {
    const id = nextId++;
    return new Promise((settle) => { pending.set(id, settle); send({ jsonrpc: '2.0', id, method, params }); });
  };
  const initialized = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-agent', version: '1.0.0' } });
  if (initialized.error !== undefined) throw new Error(`the MCP server refused initialize: ${JSON.stringify(initialized.error)}`);
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const listed = await ask('tools/list', {});
  if (listed.error !== undefined) throw new Error(`the MCP server refused tools/list: ${JSON.stringify(listed.error)}`);
  const tools = ((listed.result as { tools?: { name?: string }[] } | undefined)?.tools ?? []).map((tool) => String(tool.name));
  return {
    tools,
    async call(tool: string, argumentsValue: unknown): Promise<McpToolAnswer> {
      const answered = await ask('tools/call', { name: tool, arguments: argumentsValue });
      if (answered.error !== undefined) throw new Error(`the MCP server refused tools/call ${tool}: ${JSON.stringify(answered.error)}`);
      const result = answered.result as { content?: { type?: string; text?: string }[]; isError?: boolean } | undefined;
      return { text: (result?.content ?? []).map((block) => String(block.text ?? '')).join(''), isError: result?.isError === true };
    },
    stop: () => { try { child.kill(); } catch { /* already gone */ } },
  };
}

/** The call one prompt asks for: the JSON the prompt carries, or `neighbors` of the id the prompt names. */
function callAskedBy(text: string): { tool: string; argumentsValue: unknown } {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      const asked = JSON.parse(trimmed) as { tool?: unknown; arguments?: unknown };
      if (typeof asked.tool === 'string') return { tool: asked.tool, argumentsValue: asked.arguments ?? {} };
    } catch { /* not a call: read it as the id of the node to look at */ }
  }
  return { tool: 'neighbors', argumentsValue: { id: trimmed } };
}

let sessionNumber = 0;
/** The one MCP client this agent's `mcp-tools` scenario speaks to. */
let mcp: McpClient | undefined;
/** Each session's stdio MCP servers, as `session/new` handed them over: a `script` scenario starts them on its first call step. */
const serversBySession = new Map<string, readonly McpServerSpec[]>();
const mcpBySession = new Map<string, McpClient>();
let pendingPrompt: { id: number | string; sessionId: string; text: string; turn: number } | undefined;
let turn = 0;

function chunk(sessionId: string, text: string): void {
  notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
}

/** The steps a `script` scenario runs for one prompt: the entry whose `matches` stands in the prompt, else the default steps. */
function stepsFor(text: string): readonly ScriptStep[] {
  for (const entry of script?.byPrompt ?? []) {
    if (entry.matches !== undefined && text.includes(entry.matches)) return entry.steps ?? [];
  }
  return script?.steps ?? [];
}

/** The MCP client of one session's first stdio server, started on the step that first needs it. */
async function mcpFor(sessionId: string): Promise<McpClient | undefined> {
  const held = mcpBySession.get(sessionId);
  if (held !== undefined) return held;
  const servers = serversBySession.get(sessionId) ?? [];
  if (servers.length === 0) return undefined;
  const client = await startMcp(servers);
  mcpBySession.set(sessionId, client);
  return client;
}

/** Runs one scripted turn: its steps in order, and the end the file names (or a wait for the client's cancel). */
async function runScript(id: number | string, sessionId: string, text: string): Promise<void> {
  const steps = stepsFor(text);
  if (steps.length === 0) {
    chunk(sessionId, 'the script names no step for this prompt');
    respond(id, { stopReason: 'end_turn' });
    return;
  }
  for (const step of steps) {
    if (step.thought !== undefined) {
      notify('session/update', { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: step.thought } } });
      continue;
    }
    if (step.sleep !== undefined) { await new Promise((resolve) => setTimeout(resolve, Number(step.sleep))); continue; }
    if (step.say !== undefined) { chunk(sessionId, step.say); continue; }
    if (step.config !== undefined) {
      notify('session/update', { sessionId, update: { sessionUpdate: 'config_option_update', configOptions: step.config } });
      continue;
    }
    if (step.usage !== undefined) {
      notify('session/update', { sessionId, update: { sessionUpdate: 'usage_update', ...(step.usage.used === undefined ? {} : { used: step.usage.used }), ...(step.usage.size === undefined ? {} : { size: step.usage.size }), ...(step.usage.cost === undefined ? {} : { cost: step.usage.cost }) } });
      continue;
    }
    if (step.call !== undefined) {
      const client = await mcpFor(sessionId);
      if (client === undefined) { chunk(sessionId, JSON.stringify({ error: 'the session was given no stdio MCP server' })); continue; }
      try {
        let answered = await client.call(String(step.call.tool), step.call.arguments ?? {});
        chunk(sessionId, JSON.stringify({ tool: step.call.tool, isError: answered.isError, text: answered.text }));
        if (step.call.compareQuestions !== undefined) {
          if (step.call.tool !== 'ask_question') throw new Error('compareQuestions is only a scripted ask_question retry');
          const pending = JSON.parse(answered.text) as { error?: { code?: string }; candidates?: { id: string; question: string }[] };
          if (pending.error?.code === 'question-comparison-required') {
            if (!Array.isArray(pending.candidates)) throw new Error('comparison refusal contains no candidate list');
            const comparison = pending.candidates.map((candidate) => {
              const decisions = step.call!.compareQuestions!.filter((decision) => decision.question === candidate.question);
              if (decisions.length !== 1 || decisions[0]!.reason.trim() === '') throw new Error(`the script has no unique reasoned semantic decision for candidate ${candidate.id}`);
              const decision = decisions[0]!;
              return { id: candidate.id, same: decision.same, reason: decision.reason };
            });
            answered = await client.call('ask_question', { ...(step.call.arguments as Record<string, unknown>), comparison });
            chunk(sessionId, JSON.stringify({ tool: step.call.tool, isError: answered.isError, text: answered.text }));
          }
        }
      } catch (error) {
        // A call the server refuses as a protocol error (no such tool) is the agent's to read, not the end of its turn.
        chunk(sessionId, JSON.stringify({ tool: step.call.tool, protocolError: (error as Error).message }));
      }
      continue;
    }
    if (step.refused !== undefined) {
      let answer: string;
      try {
        const reply = step.refused === 'fs-read' ? await ask('fs/read_text_file', { sessionId, path: '/etc/hostname' })
          : step.refused === 'fs-write' ? await ask('fs/write_text_file', { sessionId, path: '/tmp/fake-agent-write', content: 'x' })
          : step.refused === 'terminal' ? await ask('terminal/create', { sessionId, command: 'ls' })
          : await ask('session/request_permission', { sessionId, toolCall: { toolCallId: 'call-1', title: 'Write a file', kind: 'edit', status: 'pending' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] });
        answer = JSON.stringify(reply.error ?? reply.result ?? null);
      } catch (error) {
        answer = `refused: ${(error as Error).message}`;
      }
      chunk(sessionId, answer);
      continue;
    }
    if (step.answerMembers !== undefined) {
      // The packet is the prompt's last balanced JSON object (the fixed part before it carries the answer object's
      // own example, so the first `{` is not the packet): each candidate is tried from the last one backwards until
      // one holds a `members` list.
      let members: { file?: string }[] = [];
      const starts = [...text.matchAll(/\{/gu)].map((match) => match.index);
      for (let index = starts.length - 1; index >= 0 && members.length === 0; index -= 1) {
        const end = balancedEndOf(text, starts[index]!);
        if (end < 0) continue;
        try {
          const parsed = JSON.parse(text.slice(starts[index]!, end + 1)) as { members?: { file?: string }[] };
          if (Array.isArray(parsed.members)) members = parsed.members;
        } catch { /* not the packet */ }
      }
      chunk(sessionId, JSON.stringify({ status: 'done', covered: members.map((member) => String(member.file ?? '')), remaining: [], ...(step.answerMembers.summary === undefined ? {} : { summary: step.answerMembers.summary }) }));
      respond(id, { stopReason: 'end_turn', usage: { totalTokens: 1200, inputTokens: 1000, outputTokens: 200 } });
      return;
    }
    if (step.answer !== undefined) {
      chunk(sessionId, JSON.stringify(step.answer));
      respond(id, { stopReason: 'end_turn', usage: { totalTokens: 1200, inputTokens: 1000, outputTokens: 200 } });
      return;
    }
    if (step.end !== undefined) {
      respond(id, { stopReason: step.end.stopReason ?? 'end_turn', ...(step.end.usage === undefined ? {} : { usage: step.end.usage }) });
      return;
    }
    if (step.exit !== undefined) {
      setTimeout(() => process.exit(step.exit), 10);
      return;
    }
    if (step.wait === true) {
      pendingPrompt = { id, sessionId, text, turn };
      return;
    }
  }
  // A script whose steps end without an answer waits for the client, which is what a unit that crosses a limit
  // sees: the turn is cancelled rather than ended by the agent.
  pendingPrompt = { id, sessionId, text, turn };
}

async function runPrompt(id: number | string, sessionId: string, text: string): Promise<void> {
  turn += 1;
  if (scenario === 'script') {
    await runScript(id, sessionId, text);
    return;
  }
  if (scenario === 'mcp-tools') {
    const asked = callAskedBy(text);
    const started = mcp;
    if (started === undefined) {
      chunk(sessionId, 'no mcp server was started');
      respond(id, { stopReason: 'end_turn' });
      return;
    }
    const answered = await started.call(asked.tool, asked.argumentsValue);
    chunk(sessionId, JSON.stringify({ tool: asked.tool, isError: answered.isError, text: answered.text, tools: started.tools }));
    respond(id, { stopReason: 'end_turn' });
    return;
  }
  if (scenario === 'recovery-rate-limit' && record !== undefined) {
    const prompts = readFileSync(record, 'utf8').trim().split('\n')
      .filter(line => JSON.parse(line).method === 'session/prompt').length;
    if (prompts <= 2) {
      // OpenCode ACP publishes these fields in the JSON-RPC error data.
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Rate limit reached', data: {
        service: 'session', errorName: 'provider.rate-limit', status: 429, retryAfterMs: 250,
      } } });
      return;
    }
  } else if (recoveryScenario && (!loaded || scenario === 'recovery-crash-loop')) {
    chunk(sessionId, 'Work before the interruption.');
    process.stdout.write('', () => process.exit(1));
    return;
  }
  if (scenario === 'silent') {
    // A turn that sends nothing and never answers, and that ignores the cancel as well: what the caller's own
    // bound alone can end.
    pendingPrompt = { id, sessionId, text, turn };
    return;
  }
  if (scenario === 'dies-mid-turn') {
    chunk(sessionId, 'stopping');
    setTimeout(() => process.exit(1), 20);
    return;
  }
  if (scenario === 'slow-turn') {
    setTimeout(() => respond(id, { stopReason: 'end_turn', usage: { totalTokens: 5, inputTokens: 4, outputTokens: 1 } }), 600);
    chunk(sessionId, 'slow');
    return;
  }
  if (scenario === 'helper' || scenario === 'silent-tree') {
    pendingPrompt = { id, sessionId, text, turn };
    // The helper inherits the agent's own stdout and stderr, so it holds the
    // client's pipes open as a real adapter's helper process does: a client
    // that waits for the stream to close would wait for this process's end.
    const helper = Bun.spawn(['sleep', '30'], { stdio: ['ignore', 'inherit', 'inherit'] });
    appendFileSync(process.env.ACP_FAKE_HELPER_RECORD ?? '/dev/null', `${helper.pid}\n`);
    chunk(sessionId, `helper ${helper.pid}`);
    return;
  }
  if (scenario === 'cancellable' || scenario === 'cancel-error' || scenario === 'cancel-usage') {
    pendingPrompt = { id, sessionId, text, turn };
    chunk(sessionId, 'working');
    return;
  }
  if (scenario === 'fs-call' || scenario === 'fs-write-call') {
    let answer: string;
    try {
      const reply = scenario === 'fs-call'
        ? await ask('fs/read_text_file', { sessionId, path: '/etc/hostname' })
        : await ask('fs/write_text_file', { sessionId, path: '/tmp/fake-agent-write', content: 'x' });
      answer = reply.error === undefined ? 'fs answer without error' : JSON.stringify(reply.error);
    } catch (error) {
      answer = `fs refused: ${(error as Error).message}`;
    }
    chunk(sessionId, answer);
    respond(id, { stopReason: 'end_turn' });
    return;
  }
  if (scenario === 'permission') {
    const reply = await ask('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 'call-1', title: 'Write a file', kind: 'edit', status: 'pending' },
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    });
    chunk(sessionId, `permission ${JSON.stringify(reply.result)}`);
    respond(id, { stopReason: 'end_turn' });
    return;
  }
  notify('session/update', { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } } });
  chunk(sessionId, `echo: ${text}`);
  chunk(sessionId, ' done');
  notify('session/update', { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'Read graph', kind: 'read', status: 'pending' } });
  notify('session/update', { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' } });
  if (scenario === 'unknown') {
    notify('session/update', { sessionId, update: { sessionUpdate: 'brand_new_variant', payload: 1 } });
  }
  if (scenario === 'extended') {
    notify('session/update', { sessionId, update: { sessionUpdate: 'session_info_update', title: 'renamed session' } });
  }
  if (scenario === 'default') {
    notify('session/update', { sessionId, update: { sessionUpdate: 'usage_update', used: 1000, size: 200000, cost: { amount: 0.5, currency: 'USD' } } });
    respond(id, { stopReason: 'end_turn', usage: { totalTokens: 42, inputTokens: 30, outputTokens: 12 } });
    return;
  }
  if (scenario === 'two-turns') {
    const usage = turn === 1 ? { totalTokens: 42, inputTokens: 30, outputTokens: 12 } : { totalTokens: 95, inputTokens: 75, outputTokens: 20 };
    respond(id, { stopReason: 'end_turn', usage });
    return;
  }
  if (scenario === 'no-usage') {
    respond(id, { stopReason: 'end_turn' });
    return;
  }
  respond(id, { stopReason: 'end_turn' });
}

const lines = createInterface({ input: process.stdin });
lines.on('line', (line: string) => {
  if (line.trim() === '') return;
  const message = JSON.parse(line) as Message;
  if (record !== undefined) appendFileSync(record, `${line}\n`);
  if (message.id !== undefined && message.method === undefined) {
    const settle = pending.get(Number(message.id));
    if (settle !== undefined) {
      pending.delete(Number(message.id));
      settle(message);
    }
    return;
  }
  switch (message.method) {
    case 'initialize':
      if (scenario === 'hang') return;
      if (scenario === 'exit-with-helper') {
        // A helper that inherits this agent's stdout and stderr — that is, the
        // client's pipes — and an agent that then ends on its own: the client
        // must still end the helper when it closes.
        const helper = Bun.spawn(['sleep', '30'], { stdio: ['ignore', 'inherit', 'inherit'] });
        appendFileSync(process.env.ACP_FAKE_HELPER_RECORD ?? '/dev/null', `${helper.pid}\n`);
        respond(message.id, {
          protocolVersion: 1,
          agentCapabilities: { loadSession: false, promptCapabilities: { image: false }, mcpCapabilities: { http: true, sse: true } },
          agentInfo: { name: 'fake-agent', title: 'Fake ACP agent', version: '1.0.0' },
          authMethods: [],
        });
        setTimeout(() => process.exit(0), 50);
        return;
      }
      if (scenario === 'late-initialize') {
        // Answers well after any sane bound, to prove the client survives a
        // request that settles when nothing is waiting for it any more.
        setTimeout(() => { send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'late failure' } }); }, 400);
        return;
      }
      if (scenario === 'crash') {
        process.stderr.write('fake agent: the credentials are missing\n');
        process.exit(1);
      }
      respond(message.id, {
        protocolVersion: scenario === 'old-protocol' ? 99 : 1,
        agentCapabilities: { loadSession: recoveryScenario && scenario !== 'recovery-unsupported', promptCapabilities: { image: false }, ...(scenario === 'no-http-mcp' ? {} : { mcpCapabilities: { http: true, sse: true } }) },
        agentInfo: { name: 'fake-agent', title: 'Fake ACP agent', version: '1.0.0' },
        authMethods: [{ id: 'local', name: 'Local credentials', description: 'Use the credentials on this machine' }],
      });
      return;
    case 'session/new': {
      sessionNumber += 1;
      if (scenario === 'auth-required') {
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Authentication required' } });
        return;
      }
      if (scenario === 'no-session-id') {
        respond(message.id, {});
        return;
      }
      const heldServers = (message.params?.['mcpServers'] ?? []) as McpServerSpec[];
      if (scenario === 'mcp-tools') {
        // An agent starts the session's MCP servers before it answers `session/new`: the server is up by
        // the time a prompt arrives, which is what the real adapters do.
        const servers = heldServers;
        void startMcp(servers).then((client) => {
          mcp = client;
          respond(message.id, { sessionId: `fake-session-${sessionNumber}`, modes: { currentModeId: 'ask' }, ...modelFields(), ...(!modelsGiven ? { models: { currentModelId: 'fake-model-1', availableModels: [] } } : {}) });
        }).catch((error: Error) => {
          send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: `the MCP server would not start: ${error.message}` } });
        });
        return;
      }
      // A `script` scenario records the session's servers and starts them at its first call step, so a script that
      // never calls a tool starts no server at all.
      serversBySession.set(`fake-session-${sessionNumber}`, heldServers);
      respond(message.id, { sessionId: `fake-session-${sessionNumber}`, modes: { currentModeId: 'ask' }, ...modelFields(), ...(!modelsGiven ? { models: { currentModelId: 'fake-model-1', availableModels: [] } } : {}) });
      // `deaf` stops reading here, in the same turn as the answer, so the client's next message meets a full pipe.
      if (scenario === 'deaf') lines.pause();
      return;
    }
    case 'session/load': {
      const sessionId = String(message.params?.sessionId);
      if (!recoveryScenario || scenario === 'recovery-missing' || sessionId !== 'fake-session-1') {
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Session not found', data: { details: 'Session not found' } } });
        return;
      }
      loaded = true;
      notify('session/update', { sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'A previously accepted task.' } } });
      chunk(sessionId, 'History replay must not enter the live prompt.');
      respond(message.id, { models: { currentModelId: 'fake-model-1', availableModels: [] } });
      return;
    }
    case 'session/prompt': {
      const params = message.params ?? {};
      void runPrompt(message.id as number, String(params.sessionId), String((params.prompt as { text?: string }[] | undefined)?.[0]?.text ?? ''));
      return;
    }
    case 'session/set_config_option': {
      const params = message.params ?? {};
      chosen[String(params['configId'])] = String(params['value']);
      if (scenario === 'config-no-state') { respond(message.id, {}); return; }
      if (scenario === 'config-other-model') chosen['model'] = 'sonnet';
      // As real adapters do, choosing the larger model resets the reasoning level, and the answer is the whole state after.
      if (params['configId'] === 'model' && params['value'] === 'opus') chosen['effort'] = 'low';
      respond(message.id, { configOptions: (modelFields() as { configOptions?: unknown }).configOptions ?? [] });
      return;
    }
    case 'session/set_model': {
      chosen['model'] = String((message.params ?? {})['modelId']);
      respond(message.id, {});
      return;
    }
    case 'session/cancel': {
      // The `silent` scenario ignores the cancel too: a turn only the caller can end is the whole point of it.
      if (scenario === 'silent' || scenario === 'silent-tree') return;
      const params = message.params ?? {};
      if (pendingPrompt !== undefined && pendingPrompt.sessionId === String(params.sessionId)) {
        const stopped = pendingPrompt;
        pendingPrompt = undefined;
        if (scenario === 'cancel-error') send({ jsonrpc: '2.0', id: stopped.id, error: { code: -32800, message: 'Request cancelled' } });
        else respond(stopped.id, { stopReason: 'cancelled', ...(scenario === 'cancel-usage' ? { usage: { inputTokens: 30, outputTokens: 12, totalTokens: 42 } } : {}) });
      }
      return;
    }
    default:
      if (message.id !== undefined) {
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `fake agent knows no method ${String(message.method)}` } });
      }
  }
});
