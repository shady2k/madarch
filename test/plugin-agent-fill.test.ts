import { startAgentFixtureObserver } from './agent-fixture-observer.js';
import { fillCliPeer } from './fill-cli-peer.js';
import { attemptReadOperations } from '../src/operations/attempt-read.js';
import { fixturePrefix, readFolderManifestText, starterManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
import { useRepositoryPlugins } from './enabled-plugins-fixture.js';
import { RELEASE_CLOSURE_HASHES } from '../src/plugin/release-closures.js';
/** Real sandboxed plugin turns and a fake ACP peer: no model, adapter install or credentials. */
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectAcpAgent } from '../src/fill/acp.js';
import { settleAgentFacts } from '../src/fill/agent-facts.js';
import { readRunAgentExchanges } from '../src/fill/agent-exchange.js';
import { pluginLogFolder } from '../src/fill/run-records.js';
import type { PluginAgentReport } from '../src/plugin/agent.js';
import { parseDocument } from 'yaml';
import { readKinds } from '../src/product/manifest/kinds.js';
import { type RunFillOptions } from '../src/fill/run.js';
import { runPublishedFixtureFill as runFill } from './fill-publication-fixture.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { readAgentUsageRows, readRunObservedUsage } from '../src/adapters/agent-usage.js';
import { reportedNewTokens } from '../src/fill/agent-meter.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { GraphContract } from '../src/graph/contract.js';
import { readRunPauseSetting, readProgress } from '../src/graph/fill-orchestration.js';
import { readProducerOutcomes } from '../src/graph/producer-outcomes.js';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';
import { readKindAssertions } from '../src/graph/records.js';
import { byCodePoint } from '../src/model/order.js';
import { closureOf } from '../src/plugin/closure.js';
import { checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import { createTestDatabaseOwner } from './test-database.js';
import { makeProduct } from './knowledge-fixture.js';

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const sandboxProblem = process.env['MADARCH_PLUGIN_SANDBOX'] === 'off' && process.env['MADARCH_SANDBOX_REQUIRED'] !== '1' ? undefined : checkCgroupDelegation(cgroupParent())?.message ?? (await sandboxSetupProblem({ cgroupParent: cgroupParent() }))?.message;
if (sandboxProblem !== undefined && process.env['MADARCH_SANDBOX_REQUIRED'] === '1') throw new Error(sandboxProblem);

const fields = [
  { name: 'id', type: 'text', meaning: 'The stable summary identity.', example: 'joined', required: true },
  { name: 'title', type: 'text', meaning: 'The statement read from the documents.', example: 'Alpha and Beta', required: true, evidence: true },
];
const outputs = { vertices: [{ kind: 'probe.summary', key: ['id'], fields }], edges: [] };
const alpha = 'Alpha\n';
const digest = createHash('sha256').update(alpha).digest('hex');
const answer = { vertices: [{ kind: 'probe.summary', key: { id: 'joined' }, values: { title: 'Alpha and Beta' }, evidence: { target: { kind: 'code.blob', key: { digest } }, path: 'docs/a.md', lineStart: 1, lineEnd: 1 } }], end: { state: 'complete' } };

/** Independent ACP framing; each assertion is conditional on actual host file answers. */
/**
 * The address the fixture's client needs, and nothing else: an operation descriptor carries Zod schemas whose internals
 * are not JSON, and a run that has rendered them holds back references, so the whole descriptor is not a value to embed
 * in the fixture's source (ALX-3869).
 */
const addressOf = (id: string): { readonly method: string; readonly path: string } => {
  const entry = attemptReadOperations.find((candidate) => candidate.id === id);
  if (entry === undefined || entry.method === undefined || entry.path === undefined) throw new Error('the attempt reads name no operation ' + id);
  return { method: entry.method, path: entry.path };
};

const FAKE = `import { createInterface } from 'node:readline';
${fillCliPeer}
const observer = undefined;
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
let sequence = 0;
const pending = new Map();
const ask = (method, params) => new Promise((resolve) => { const id = 'fake-' + ++sequence; pending.set(id, resolve); send({id, method, params}); });
/** The unit's typed submission (ALX-2178, PR 1): its facts and its final marker, never the chat text. */
const tool = async (name, args) => (await invoke(name, args)).data;
const graphRequest = (op, args) => fetch(new URL(op.path, process.env.MADARCH_API_URL), {
  method: op.method,
  headers: { authorization: 'Bearer ' + process.env.MADARCH_RUN_TOKEN, 'content-type': 'application/json' },
  ...(args === undefined ? {} : { body: JSON.stringify(args) }),
});
const list = ${JSON.stringify(addressOf('attempt.ls'))};
const cat = ${JSON.stringify(addressOf('attempt.cat'))};
let cancelledPrompt;
/** The cancellation the host sent for the prompt in flight, as an event and never as a clock. */
let cancelArrived = () => undefined;
const cancelSignal = () => new Promise((resolve) => { cancelArrived = resolve; });
const shareUsage = { inputTokens: 40, cachedReadTokens: 520, totalTokens: 560 };
const delayedUsage = { inputTokens: 8512, outputTokens: 5781, cachedReadTokens: 960384, totalTokens: 974677 };
createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (!m.method) { pending.get(m.id)?.(m); pending.delete(m.id); return; }
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  if (m.method === 'session/load') {
    if (observer !== undefined) await fetch(observer + '/session', { method: 'POST', body: JSON.stringify(m.method) });
    send({ id: m.id, error: { code: -32603, message: 'Internal error', data: { details: 'Saved session could not be loaded' } } });
  }
  if (m.method === 'session/new') {
    if (observer !== undefined) await fetch(observer + '/session', { method: 'POST', body: JSON.stringify(m.method) });
    send({ id: m.id, result: { sessionId: 'fixture-session', models: { currentModelId: 'fixture-model', availableModels: [{ modelId: 'fixture-model', name: 'Fixture model' }] } } });
  }
  if (m.method === 'session/cancel' && cancelledPrompt !== undefined) {
    const usage = process.argv[3] === 'unit-share' ? shareUsage : { inputTokens: 11841, cachedReadTokens: 189760, totalTokens: 201601 };
    send({ id: cancelledPrompt, result: { stopReason: 'cancelled', usage } });
    cancelledPrompt = undefined;
    cancelArrived();
  }
  if (m.method === 'session/prompt') {
    const sessionId = m.params.sessionId;
    if (observer !== undefined) await fetch(observer + '/prompt', { method: 'POST', body: JSON.stringify(m.params.prompt[0].text) });
    if (process.argv[3] === 'delayed-share' && m.params.prompt[0].text.includes('Task: {"kind":"probe.reader"')) {
      for (let i = 0; i < 2; i++) {
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 131_401, size: 200_000 } } });
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'read-' + i, title: 'Read the graph', kind: 'read', status: 'pending' } } });
        const reply = await graphRequest(list);
        if (!reply.ok) throw new Error('The live estimate should leave the read admitted');
        await reply.text();
        const note = reply.headers.get('x-madarch-note');
        if (note !== null) throw new Error('A cache read spends nothing, so no answer should wrap: ' + decodeURIComponent(note));
      }
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'none' } } } });
      send({ id: m.id, result: { stopReason: 'end_turn', usage: delayedUsage } });
      return;
    }
    if (process.argv[3] === 'unit-share' && m.params.prompt[0].text.includes('Task: {"kind":"probe.reader"')) {
      cancelledPrompt = m.id;
      const cancelled = cancelSignal();
      const say = (text) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
      // The agent reads and reads without submitting, and streams what it reads into its answer: 3,584 characters is
      // 896 tokens, which is past four fifths of its 1,000-token share and still under it, and the context its adapter
      // reports is 200,000 tokens of a conversation the provider re-sends, which spends nothing (owner's decision,
      // 2026-12-12, ALX-3859).
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 200_000, size: 200_000 } } });
      say('reading '.repeat(148)); // 1,184 characters: 296 tokens
      say('words '.repeat(400)); // 2,400 characters, so 3,584 in all: 896 tokens
      // The meter takes one chunk at a time and the client reads this pipe in order, so an answer to a request written
      // after the chunks cannot come back before those chunks were metered: this exchange is the wait that makes the
      // checks below reachable, and the host refuses the permission it is asked for (review ALX-3904).
      const waited = await ask('session/request_permission', {
        sessionId, toolCall: { toolCallId: 'share-wait', title: 'Read the next document', kind: 'read' }, options: [],
      });
      if (waited.result === undefined) throw new Error('The host answered no permission request: ' + JSON.stringify(waited.error));
      // The first answer after four fifths spent is a refusal: the notice must ride it too. A note taken and dropped
      // with a refused answer is taken for good, and the agent would only hear of the limit at the hard stop (review
      // ALX-3897).
      const refused = await graphRequest(cat, { paths: ['docs/absent.md'] });
      await refused.text();
      if (refused.ok) throw new Error('A read of a path the repository does not hold should be refused');
      const refusedNote = refused.headers.get('x-madarch-note');
      if (refusedNote === null || !decodeURIComponent(refusedNote).includes('Append the facts you can support to out/facts.jsonl now')) {
        throw new Error('The refused answer near the share did not carry the wrap notice in its header: ' + String(refusedNote));
      }
      // The answer that follows carries it as well, and the body stays the operation's own data: the note never reaches
      // the JSON of standard output.
      const reply = await graphRequest(list);
      const answered = await reply.json();
      if (!reply.ok) throw new Error('The graph listing near the share should be answered: ' + JSON.stringify(answered));
      if (Object.hasOwn(answered, 'note')) throw new Error('The note belongs in the header, not in the body: ' + JSON.stringify(answered));
      const note = reply.headers.get('x-madarch-note');
      if (note === null || !decodeURIComponent(note).includes('Append the facts you can support to out/facts.jsonl now')) {
        throw new Error('The graph answer near the share did not carry the wrap notice in its header: ' + String(note));
      }
      // The bound cuts the turn from inside: 1,200 further characters take the answer to 1,196 tokens, the host
      // cancels, and the cancelled answer is taken with its report.
      say('words '.repeat(200)); // 1,200 characters: 300 tokens
      await Promise.race([cancelled, new Promise(resolve => setTimeout(resolve, 5_000))]);
      if (cancelledPrompt === undefined) return;
      cancelledPrompt = undefined;
      send({ id: m.id, result: { stopReason: 'end_turn', usage: shareUsage } });
      return;
    }
    if (process.argv[3] === 'budget-report') {
      const inputTokens = 201601;
      const cachedReadTokens = 189760;
      send({ id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens, cachedReadTokens, totalTokens: inputTokens + cachedReadTokens } } });
      return;
    }
    const read = async (path) => {
      if (process.argv[2] !== 'graph') return await ask('fs/read_text_file', { sessionId, path: '/repo/' + path });
      const answer = await tool('cat', [path]);
      return { result: { content: unnumber(answer.data?.text) }, error: answer.error };
    };
    const a = await read('docs/a.md');
    const b = await read('docs/b.md');
    if (process.argv[3] === 'long-research') {
      for (let i = 0; i < 28; i++) {
        const response = await graphRequest(cat, { paths: ['docs/a.md'] });
        const extra = await response.json();
        if (!response.ok || unnumber(extra.data?.text) !== 'Alpha\\n') throw new Error('Source read ' + (i + 3) + ' was refused before the first batch');
      }
    }
    const outside = process.argv[2] === 'graph' ? undefined : await read('private.md');
    const write = await ask('fs/write_text_file', { sessionId, path: '/repo/docs/a.md', content: 'changed' });
    // No shell: the agent asks for a terminal, and the client offers none (owner's decision, 2026-11-15; decision 0038).
    const shell = await ask('terminal/create', { sessionId, command: 'cat /etc/hostname', args: [] });
    const ok = a.result?.content === 'Alpha\\n' && b.result?.content === 'Beta\\n' && (outside === undefined || outside.error) && write.error && shell.error;
    const result = ok ? ${JSON.stringify(answer)} : { vertices: [{ kind: 'fixture-read-refusal', key: {}, values: { detail: JSON.stringify({ a, b, outside, write, shell }) } }], end: { state: 'complete' } };
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 31, size: 1000 } } });
    await submitFixtureFacts(result);
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Submitted the summary' } } } });
    const usage = process.argv[3] === 'long-research' ? {
      inputTokens: 8500, cachedWriteTokens: 500, cachedReadTokens: 189760, totalTokens: 198760,
    } : undefined;
    send({ id: m.id, result: { stopReason: 'end_turn', usage } });
  }
});
`;

function fixture(agent: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-fill-'));
  roots.push(root);
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'docs'), { recursive: true });
  writeFileSync(join(repo, 'docs/a.md'), alpha);
  writeFileSync(join(repo, 'docs/b.md'), 'Beta\n');
  writeFileSync(join(repo, 'private.md'), 'Not an allowed graph file\n');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'documents');
  const home = join(root, 'home');
  mkdirSync(home);
  const product = makeProduct(home, 'agent-fixture', repo, 'repo');
  const folder = join(product, 'plugins/probe-summary');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'plugin.json'), JSON.stringify({ name: 'probe-summary', version: '1.0.0', tier: 'ordinary', capabilities: ['agents'], entry: 'main.ts', runtime: { name: 'bun', version: Bun.version }, produces: [{ kind: 'probe.summary', fields: '*', reads: ['code.file', 'code.blob'] }], ...(agent ? { agent: { prompt: 'prompt.md', acpReadFiles: true, roots: ['repo/docs'] } } : {}) }));
  writeFileSync(join(folder, 'prompt.md'), 'Read both allowed documents and state one evidenced summary.');
  writeFileSync(join(folder, 'contract.json'), JSON.stringify({ id: 'probe-summary', version: '1.0.0', outputs, rights: { network: 'none', graph: true, graphReads: ['files', 'value', 'ownFacts'] } }));
  writeFileSync(join(folder, 'main.ts'), `import { definePlugin } from 'madarch-plugin-sdk';\nawait definePlugin({name:'probe-summary',version:'1.0.0',graph:true,contract:${JSON.stringify(outputs)},extract:async(unit,context)=>${agent ? 'await context.agent(unit.inputs)' : `(${JSON.stringify(answer)})`}});\n`);
  const manifestText = `language: en
kinds:
  code.file: { source: graph, capability: git }
  code.repository: { source: graph, capability: git }
  code.directory: { source: graph, capability: git }
  probe.summary:
    id: probe.summary
    group: code.structure
    purpose: structure
    audience: [developer, architect]
    definition: A summary of the fixture documents.
    sources: ["https://example.test/probe-summary"]
    acquisition: [agent-from-graph]
    relation-constraints: { out: [], in: [] }
    template-policy: page
    labels:
      en: { one: Summary, many: Summaries }
      ru: { one: Сводка, many: Сводки }
    description:
      en: A summary of the fixture documents.
      ru: Сводка документов примера.
    
    source: graph
    derives-from: [code.file]
    key: [id]
    fields:
      - { name: id, type: text, binding: "probe-summary@1.id" }
      - { name: title, type: text, binding: "probe-summary@1.title" }
edges:
  - { name: code.contains, from: [code.repository, code.directory], to: [code.directory, code.file, code.gitlink], capability: git }
  - { name: code.as-is, from: [code.repository], to: [code.commit], capability: git }
plugins:
  - { id: probe-summary, version: 1, path: plugins/probe-summary, inputs: [code.file], outputs: [probe.summary], closure: [plugins/probe-summary/contract.json, plugins/probe-summary/main.ts, plugins/probe-summary/plugin.json, plugins/probe-summary/prompt.md] }
`;
  writeFolderManifest(product, manifestText);
  const manifest = parseDocument(readFolderManifestText(product));
  const starter = parseDocument(starterManifestText()).toJS();
  // The fixture's own kind is a concept the fixture defines, so its catalogue declares the prefix.
  manifest.set('catalog', { ...starter['catalog'], 'concept-prefixes': { probe: fixturePrefix('probe'), ...starter['catalog']['concept-prefixes'] } });
  for (const key of ['value-types', 'groups', 'properties', 'purposes', 'roles']) manifest.set(key, starter[key]);
  const semanticRoles = ['repository', 'directory', 'file', 'source', 'author', 'commit', 'evidence-support'];
  manifest.set('semantic-bindings', Object.fromEntries(semanticRoles.map((role) => [role, starter['semantic-bindings'][role]])));
  for (const name of ['code.repository', 'product-profile', 'code.directory', 'code.file', 'code.gitlink', 'code.commit', 'code.author', 'code.blob']) {
    manifest.setIn(['kinds', name], starter.kinds[name]);
  }
  writeFolderManifest(product, manifest.toString());
  const closure = closureOf(folder).hash;
  writeFileSync(join(product, 'madarch/plugins.lock'), `plugins:\n  - { id: probe-summary, version: 1.0.0, closure: ${closure}, path: plugins/probe-summary }\n`);
  useRepositoryPlugins(product);
  git(product, 'add', '-A');
  git(product, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'plugin');
  const fake = join(root, 'fake-acp.ts');
  writeFileSync(fake, FAKE);
  return { root, home, product, repo, closure, fake, manifestText };
}

/** A scripted peer that leaves the fixture output under ACP control. */
const submissionPeer = (prompt: string, usage?: { inputTokens: number; outputTokens: number }) => `import { createInterface } from 'node:readline';
${fillCliPeer}
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
let sequence = 0;
createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (!m.method) return;
  if (m.method === 'initialize') { send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } }); return; }
  if (m.method === 'session/new') { send({ id: m.id, result: { sessionId: 'malformed-session', models: { currentModelId: 'fixture-model', availableModels: [{ modelId: 'fixture-model', name: 'Fixture model' }] } } }); return; }
  if (m.method !== 'session/prompt') return;
  const say = (text) => send({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
  ${prompt}
  send({ id: m.id, result: ${JSON.stringify({ stopReason: 'end_turn', usage })} });
});
`;

const MALFORMED = submissionPeer("appendFixtureFact('out/facts.jsonl', '{'); say('partial');", { inputTokens: 2, outputTokens: 1 });

async function readSummaries(owner: DatabaseOwner, contract: GraphContract) {
  return await owner.transaction('snapshot', (tx) => readKindAssertions(tx, 'vertex', 'probe.summary', ['title'], { contract }));
}

async function readSummaryOpinions(owner: DatabaseOwner, contract: GraphContract) {
  return await owner.transaction('snapshot', async (tx) => {
    const rows = await readKindAssertions(tx, 'vertex', 'probe.summary', ['title'], { contract });
    const sources = await readKindAssertions(tx, 'vertex', 'plugin', ['label']);
    return rows.flatMap((row) => row.assertions
      .filter((assertion) => assertion.property === 'title' && assertion.active)
      .map((assertion) => ({ title: assertion.value, producer: sources.find((source) => source.uid === assertion.source)?.values.label })))
      .sort((left, right) => byCodePoint(String(left.producer), String(right.producer)));
  });
}

test('a factless ACP turn requires a valid coverage marker and usage', async () => {
  const host = {
    read: () => ({ vertices: [], edges: [], removals: [], problems: [], end: undefined, dropped: [] }),
    accept: async () => undefined,
    note: () => {},
    diagnose: () => {},
  };
  const turn = { bytes: Buffer.alloc(0), stopReason: 'end_turn' };
  await expect(settleAgentFacts({ ...turn, text: 'Unexpected adapter output\nSecond line', usageReported: true }, host))
    .rejects.toThrow('Unexpected adapter output');
  await expect(settleAgentFacts({ ...turn, text: 'none', usageReported: false }, host))
    .rejects.toThrow('The agent reported no model usage.');
  await expect(settleAgentFacts({ ...turn, text: 'none', usageReported: true }, host))
    .resolves.toMatchObject({ end: { state: 'partial', cause: 'The agent found no facts.' } });
});

describe.skipIf(sandboxProblem !== undefined)('plugin agent parts in the one fill', () => {
  test('a factless ACP turn shows the adapter failure in the run detail', async () => {
    const f = fixture(true);
    const reason = 'workspace routing discovery failed';
    const answer = `Warning: Falling back from WebSockets to HTTPS transport. ${reason}\n\n${reason}\n\n`;
    writeFileSync(f.fake, submissionPeer(`say(${JSON.stringify(answer)});`));
    const contract = await readPinnedGraphContract(f.product);
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
    try {
      const run = await runFill({
        product: f.product, targets: { kinds: ['probe.summary'] }, tokenCap: 10_000, database: owner, home: f.home,
        prepareContract: async graphContract => { await prepareStore(owner, { contract: graphContract }); },
        releaseHashes: [...RELEASE_CLOSURE_HASHES, f.closure], steps: ['plugin-turns'], limits: { retries: 0 },
        pluginAgent: { adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake] }, connect: connectAcpAgent },
      });
      if (!run.ok) throw new Error(JSON.stringify(run));
      const unitId = 'plugin-turns/probe-summary:probe.summary';
      const completion = (await readProducerOutcomes(owner, { runId: run.runId, unitId })).at(-1);
      expect(completion?.outcome).toBe('failed');
      expect(completion?.reason).toContain(reason);
      expect(completion?.reason).not.toContain('Warning:');
      const detail = await readFillRunDetail(owner, run.runId, { detail: true, now: Date.now() });
      if (detail === null || !('steps' in detail)) throw new Error('The run detail has no step projection');
      expect(detail.steps.find(step => step.unitId === unitId)).toMatchObject({
        outcome: 'failure', failure: { reason: expect.stringContaining(reason) },
      });
    } finally { await owner.close(); }
  }, 120_000);

  test.each(['partial', 'empty', 'long', 'loop'] as const)('file submission preserves the outcome of the %s ACP turn', async (mode) => {
    const f = fixture(true);
    const contract = await readPinnedGraphContract(f.product);
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
    const fact = { ...answer.vertices[0]!, evidence: { path: 'docs/a.md', lineStart: 1, lineEnd: 1, quote: 'Alpha' } };
    const write = 'appendFixtureFact("out/facts.jsonl", ' + JSON.stringify('  \n' + JSON.stringify(fact) + '\n\n') + ');';
    const read = `for (let i = 0; i < 41; i++) {
      const reply = await fetch(process.env.MADARCH_API_URL + '/api/attempt/source/ls', {
        headers: { authorization: 'Bearer ' + process.env.MADARCH_RUN_TOKEN },
      });
      if (!reply.ok) return;
    }`;
    const repeatedRefusal = `for (let i = 0; i < 3; i++) {
      await fetch(process.env.MADARCH_API_URL + '/api/attempt/source/ls?path=missing', {
        headers: { authorization: 'Bearer ' + process.env.MADARCH_RUN_TOKEN },
      }).then(reply => reply.text());
    }`;
    const scenarios = { empty: 'process.exit(17);', partial: write + 'process.exit(17);', long: write + read, loop: repeatedRefusal };
    writeFileSync(f.fake, submissionPeer(scenarios[mode]));
    try {
      const run = await runFill({
        product: f.product, targets: { kinds: ['probe.summary'] }, tokenCap: 10_000, database: owner, home: f.home,
        prepareContract: async contract => { await prepareStore(owner, { contract }); },
        releaseHashes: [...RELEASE_CLOSURE_HASHES, f.closure], steps: ['plugin-turns'], limits: { retries: 1, retryDelayMs: 0 },
        pluginAgent: { adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake] }, connect: connectAcpAgent },
      });
      if (!run.ok) throw new Error(JSON.stringify(run));
      const unitId = 'plugin-turns/probe-summary:probe.summary';
      if (mode === 'empty') {
        expect(run.units.find(unit => unit.unitId === unitId)).toMatchObject({ state: 'failed', attempts: 2 });
        expect((await readProducerOutcomes(owner, { runId: run.runId, unitId })).at(-1))
          .toMatchObject({ outcome: 'failed', reason: expect.stringContaining('session/prompt') });
        return;
      }
      if (mode === 'loop') {
        expect(run.units.find(unit => unit.unitId === unitId)).toMatchObject({ state: 'failed', attempts: 1 });
        expect((await readProgress(owner, run.runId)).find(event => event.kind === 'unit-failed' && event.unitId === unitId)?.summary)
          .toContain('stopped by its loop bound');
        return;
      }
      expect(run.units.find(unit => unit.unitId === unitId)).toMatchObject({ state: 'published', attempts: 1 });
      const outcomes = await readProducerOutcomes(owner, { runId: run.runId, unitId });
      expect(outcomes.at(-1)).toMatchObject({ outcome: 'completed', produced: 1, end: mode === 'long' ? 'complete' : 'partial' });
      const [summary] = await readSummaries(owner, contract);
      expect(summary?.selectedAssertions.find(assertion => assertion.property === 'title')?.evidenceAttachments[0])
        .toMatchObject({ key: { digest } });
    } finally { await owner.close(); }
  }, 120_000);

  test('a pressed fill runs ACP over two graph files, denies outside reads and writes, and publishes evidence', async () => {
    const f = fixture(true);
    const contract = await readPinnedGraphContract(f.product);
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
    const sessions: PluginAgentReport[] = [];
    const observer = startAgentFixtureObserver<string>();
    writeFileSync(f.fake, FAKE.replace('const observer = undefined;', `const observer = ${JSON.stringify(observer.url)};`));
    try {
      const run = await runFill({ sink: (event) => { if (event.kind === 'unit-failed' || event.kind === 'unit-blocked') console.error(event.summary); }, product: f.product, targets: { kinds: ['probe.summary'] }, tokenCap: 1000, database: owner, prepareContract: async (contract) => { await prepareStore(owner, { contract }); }, home: f.home, releaseHashes: [...RELEASE_CLOSURE_HASHES, f.closure], steps: ['plugin-turns'], pluginAgent: {
        adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake] },
        connect: connectAcpAgent,
        onSession: (session) => sessions.push(session),
      } });
      expect(run.ok).toBe(true);
      if (!run.ok) return;
      expect(run.state).toBe('succeeded');
      const rows = await readSummaries(owner, contract);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.values.title).toBe('Alpha and Beta');
      const title = rows[0]?.selectedAssertions.find((assertion) => assertion.property === 'title');
      // A citation names its file, its lines and the blob of those lines, and the commit the product pinned that blob at.
      const head = execFileSync('git', ['-C', f.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      expect(title?.evidenceAttachments.map((attachment) => ({ key: attachment.key, locator: JSON.parse(attachment.locator).locator }))).toEqual([
        { key: { digest }, locator: { commit: head, digest, path: 'docs/a.md', lineStart: 1, lineEnd: 1 } },
      ]);
      expect(readFileSync(join(f.repo, 'docs/a.md'), 'utf8')).toBe('Alpha\n');
      expect(sessions.length).toBeGreaterThanOrEqual(1);
      expect(sessions.every((session) => session.agentId === 'fixture-acp')).toBe(true);
      expect(sessions[0]?.agentId).toBe('fixture-acp');
      expect(sessions[0]?.model).toBe('fixture-model');
      expect(sessions[0]?.usage.context).toEqual({ used: 31, size: 1000 });
      // The task the agent was sent names one language (madarch-64o5.107): the kind's manifest words are English in the
      // prompt, and the Russian ones the fixture declares reach no agent.
      const prompt = observer.observations('prompt')[0];
      if (prompt === undefined) throw new Error('The fixture agent reported no prompt.');
      expect(prompt).toContain('Read both allowed documents and state one evidenced summary.');
      expect(prompt).toContain('A summary of the fixture documents.');
      expect(prompt).not.toMatch(/[\u0400-\u04FF]/u);
      // The unit's whole exchange is madarch's own record (madarch-64o5.88): what it was given, the files it opened,
      // what it returned and the context it reported — not only what the agent chose to keep in its own transcript.
      const exchanges = readRunAgentExchanges(join(f.home, 'traces'), run.runId);
      expect(exchanges.problems).toEqual([]);
      const unit = exchanges.units.find((one) => one.unit === 'probe-summary:probe.summary');
      expect(unit).toBeDefined();
      expect(unit?.state).toBe('turned');
      expect(unit?.given.prompt).toContain('Read both allowed documents and state one evidenced summary.');
      expect(unit?.given.prompt).toContain('Task:');
      expect(unit?.given.files).toEqual(['repo/docs/a.md', 'repo/docs/b.md']);
      // The two allowed documents, and the first of them again: the product reads it once more to prove the quote the
      // fact cites, and nothing outside the two files is ever opened, however often it is read.
      expect(unit?.opened.map(({ repository, path }) => ({ repository, path }))).toEqual([
        { repository: 'repo', path: 'docs/a.md' },
        { repository: 'repo', path: 'docs/b.md' },
        { repository: 'repo', path: 'docs/a.md' },
      ]);
      expect(unit?.returned?.text).toContain('Submitted the summary');
      expect(unit?.usage?.context).toEqual({ used: 31, size: 1000 });
      // Each plugin run's standard error is kept with the run too (madarch-64o5.88): the unit's scratch folder is
      // temporary, and the logs page reads the record after it is gone.
      const pluginLogs = readdirSync(pluginLogFolder(join(f.home, 'traces'), run.runId));
      expect(pluginLogs.length).toBeGreaterThanOrEqual(1);
    } finally { await observer.close(); await owner.close(); }

  }, 120_000);

  test('the bundled general agent refines a declared kind already filled by another plugin', async () => {
    const f = fixture(true);
    const manifest = parseDocument(readFolderManifestText(f.product));
    manifest.setIn(['plugins'], [...(manifest.getIn(['plugins']) as import('yaml').YAMLSeq).toJSON(), { id: 'agent-fill', version: 1, path: 'plugins/agent-fill', inputs: [], outputs: [], closure: ['plugins/agent-fill/contract.json', 'plugins/agent-fill/main.ts', 'plugins/agent-fill/plugin.json', 'plugins/agent-fill/prompt.md'] }]);
    manifest.setIn(['kinds', 'probe.summary', 'agent'], { plugin: 'agent-fill', fields: '*', refines: ['probe-summary'] });
    const probe = JSON.parse(readFileSync(join(f.product, 'plugins/probe-summary/plugin.json'), 'utf8'));
    delete probe.agent;
    writeFileSync(join(f.product, 'plugins/probe-summary/plugin.json'), JSON.stringify(probe));
    writeFolderManifest(f.product, manifest.toString());
    writeFileSync(join(f.product, 'plugins/probe-summary/main.ts'), `import { definePlugin } from 'madarch-plugin-sdk';\nawait definePlugin({name:'probe-summary',version:'1.0.0',graph:true,contract:${JSON.stringify(outputs)},extract:async()=>(${JSON.stringify(answer)})});\n`);
    const probeClosure = closureOf(join(f.product, 'plugins/probe-summary')).hash;
    const closure = closureOf(join(f.product, 'plugins/agent-fill')).hash;
    writeFileSync(join(f.product, 'madarch/plugins.lock'), `plugins:
  - { id: probe-summary, version: 1.0.0, closure: ${probeClosure}, path: plugins/probe-summary }
  - { id: agent-fill, version: 1.0.0, closure: ${closure}, path: plugins/agent-fill }
`);
    useRepositoryPlugins(f.product);
    const declarations = readKinds(f.product);
    expect(declarations.present).toBe(true);
    if (!declarations.present) throw new Error('the fixture manifest is absent');
    expect(declarations.manifest.findings).toEqual([]);
    execFileSync('git', ['-C', f.product, 'add', '-A']);
    execFileSync('git', ['-C', f.product, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'agent-bound kind']);
    const contract = await readPinnedGraphContract(f.product);
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
    try {
      const run = await runFill({ sink: (event) => { if (event.kind === 'unit-failed' || event.kind === 'unit-blocked') console.error(event.summary); }, product: f.product, targets: { kinds: ['probe.summary'] }, tokenCap: 1000, database: owner, prepareContract: async (contract) => { await prepareStore(owner, { contract }); }, home: f.home, releaseHashes: [...RELEASE_CLOSURE_HASHES, closure, probeClosure], steps: ['plugin-turns'], pluginAgent: {
        adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'graph'] },
        connect: connectAcpAgent,
      } });
      expect(run.ok).toBe(true);
      if (!run.ok) return;
      expect(run.state).toBe('succeeded');
      expect(run.units.some((unit) => unit.unitId === 'plugin-turns/agent-fill:probe.summary')).toBe(true);
      expect(await readSummaryOpinions(owner, contract)).toEqual([{ title: 'Alpha and Beta', producer: 'agent-fill' }, { title: 'Alpha and Beta', producer: 'probe-summary' }]);
    } finally { await owner.close(); }
  }, 120_000);

  test('a paused agent starts a new attempt and publishes after 30 reads', async () => {
    const f = fixture(true);
    const manifest = parseDocument(readFolderManifestText(f.product));
    manifest.setIn(['plugins'], [{ id: 'agent-fill', version: 1, path: 'plugins/agent-fill', inputs: [], outputs: [], closure: ['plugins/agent-fill/contract.json', 'plugins/agent-fill/main.ts', 'plugins/agent-fill/plugin.json', 'plugins/agent-fill/prompt.md'] }]);
    manifest.setIn(['kinds', 'probe.summary', 'fields'], [{ name: 'id', type: 'text' }, { name: 'title', type: 'text' }]);
    manifest.setIn(['kinds', 'probe.summary', 'agent'], { plugin: 'agent-fill', fields: '*' });
    writeFolderManifest(f.product, manifest.toString());
    const closure = closureOf(join(f.product, 'plugins/agent-fill')).hash;
    writeFileSync(join(f.product, 'madarch/plugins.lock'), `plugins:
  - { id: agent-fill, version: 1.0.0, closure: ${closure}, path: plugins/agent-fill }
`);
    useRepositoryPlugins(f.product);
    const declarations = readKinds(f.product);
    expect(declarations.present).toBe(true);
    if (!declarations.present) throw new Error('the fixture manifest is absent');
    expect(declarations.manifest.findings).toEqual([]);
    execFileSync('git', ['-C', f.product, 'add', '-A']);
    execFileSync('git', ['-C', f.product, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'agent-bound kind']);
    const contract = await readPinnedGraphContract(f.product);
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
    const observer = startAgentFixtureObserver<string>();
    writeFileSync(f.fake, FAKE.replace('const observer = undefined;', `const observer = ${JSON.stringify(observer.url)};`));
    try {
      const options: RunFillOptions = {
        product: f.product, targets: { kinds: ['probe.summary'] }, database: owner,
        prepareContract: async (contract) => { await prepareStore(owner, { contract }); },
        home: f.home, releaseHashes: [...RELEASE_CLOSURE_HASHES, closure], steps: ['plugin-turns'],
      };
      const agentFor = (scenario: string) => ({
        adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'graph', scenario] },
        cwd: join(f.home, 'agent'),
        connect: connectAcpAgent,
      });
      const paused = await runFill({ ...options, pauseAfterTokens: 200_000, pluginAgent: agentFor('budget-report') });
      if (!paused.ok) throw new Error(paused.reason);
      expect(paused.state).toBe('paused');
      const events = await readProgress(owner, paused.runId);
      expect(events.filter((event) => event.kind === 'run-paused' && event.summary.includes('201,601 new tokens'))).toHaveLength(1);
      expect(events.some((event) => event.kind === 'run-paused' && event.summary.includes('active work drained'))).toBe(true);
      expect(events.find((event) => event.kind === 'unit-cancelled')?.summary).toContain("run's spend bound");
      expect(await readSummaryOpinions(owner, contract)).toEqual([]);

      const resumed = await runFill({ ...options, runId: paused.runId, resume: { addTokens: 10_000 }, pluginAgent: agentFor('long-research') });
      if (!resumed.ok) throw new Error(resumed.reason);
      if (resumed.state !== 'paused') {
        const progress = (await readProgress(owner, resumed.runId)).slice(-12).map(event => event.summary);
        throw new Error(`Resumed fill ended ${resumed.state}\n${progress.join('\n')}`);
      }
      expect(resumed.runId).toBe(paused.runId);
      expect(await readRunPauseSetting(owner, paused.runId)).toMatchObject({
        afterTokens: 210_000, reason: expect.stringContaining('210,601 new tokens'),
      });
      const resumedEvents = await readProgress(owner, resumed.runId);
      expect(resumedEvents.filter((event) => event.kind === 'run-started')).toHaveLength(2);
      expect(await readSummaryOpinions(owner, contract)).toEqual([{ title: 'Alpha and Beta', producer: 'agent-fill' }]);
      expect(observer.observations('session')).toEqual(['session/new', 'session/new']);
      expect(observer.observations('prompt')[0]).toContain('out/facts.jsonl');
      expect(observer.observations('prompt')[1]).toContain('Task: {"kind":"probe.summary"');
    } finally { await observer.close(); await owner.close(); }
  }, 120_000);

  test('a resumed run spends against the cap the whole run was pressed with, not against a fresh one', async () => {
    const f = fixture(true);
    const manifest = parseDocument(readFolderManifestText(f.product));
    manifest.setIn(['plugins'], [{ id: 'agent-fill', version: 1, path: 'plugins/agent-fill', inputs: [], outputs: [], closure: ['plugins/agent-fill/contract.json', 'plugins/agent-fill/main.ts', 'plugins/agent-fill/plugin.json', 'plugins/agent-fill/prompt.md'] }]);
    manifest.setIn(['kinds', 'probe.summary', 'fields'], [{ name: 'id', type: 'text' }, { name: 'title', type: 'text' }]);
    manifest.setIn(['kinds', 'probe.summary', 'agent'], { plugin: 'agent-fill', fields: '*' });
    writeFolderManifest(f.product, manifest.toString());
    const closure = closureOf(join(f.product, 'plugins/agent-fill')).hash;
    writeFileSync(join(f.product, 'madarch/plugins.lock'), `plugins:
  - { id: agent-fill, version: 1.0.0, closure: ${closure}, path: plugins/agent-fill }
`);
    useRepositoryPlugins(f.product);
    const declarations = readKinds(f.product);
    expect(declarations.present).toBe(true);
    if (!declarations.present) throw new Error('the fixture manifest is absent');
    expect(declarations.manifest.findings).toEqual([]);
    execFileSync('git', ['-C', f.product, 'add', '-A']);
    execFileSync('git', ['-C', f.product, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'agent-bound kind']);
    const contract = await readPinnedGraphContract(f.product);
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
    const observer = startAgentFixtureObserver<string>();
    writeFileSync(f.fake, FAKE.replace('const observer = undefined;', `const observer = ${JSON.stringify(observer.url)};`));
    try {
      const options: RunFillOptions = {
        product: f.product, targets: { kinds: ['probe.summary'] }, database: owner,
        prepareContract: async (contract) => { await prepareStore(owner, { contract }); },
        home: f.home, releaseHashes: [...RELEASE_CLOSURE_HASHES, closure], steps: ['plugin-turns'],
      };
      const agentFor = (scenario: string) => ({
        adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'graph', scenario] },
        cwd: join(f.home, 'agent'),
        connect: connectAcpAgent,
      });
      // The press is capped and soft-paused at the same figure: its first attempt pauses holding what it spent.
      const cap = 200_000;
      const paused = await runFill({ ...options, tokenCap: cap, pauseAfterTokens: cap, pluginAgent: agentFor('budget-report') });
      if (!paused.ok) throw new Error(paused.reason);
      expect(paused.state).toBe('paused');
      // The report states 201,601 input tokens and 189,760 cache reads: only the new tokens count against the cap.
      const spent = reportedNewTokens(await readAgentUsageRows(owner, paused.runId, 'agent-fill:probe.summary')).tokens;
      expect(spent).toBe(201_601);
      expect(spent).toBeLessThan((await readRunObservedUsage(owner, paused.runId)).totalTokens);
      const eventsBefore = (await readProgress(owner, paused.runId)).length;
      // The resume continues the same run: its cap counts the spend the run already holds, so the new process's budget
      // starts from it rather than from zero, and the run cannot spend the whole cap a second time.
      const resumed = await runFill({ ...options, tokenCap: cap, runId: paused.runId, resume: { addTokens: 10_000 }, pluginAgent: agentFor('long-research') });
      if (!resumed.ok) throw new Error(resumed.reason);
      const resumedEvents = (await readProgress(owner, resumed.runId)).slice(eventsBefore);
      // The unit is stopped before it asks anything: the cap counts the spend the run already holds.
      const stopped = resumedEvents
        .filter(event => event.unitId === 'plugin-turns/agent-fill:probe.summary' && (event.kind === 'unit-failed' || event.kind === 'unit-cancelled'))
        .map(event => event.summary ?? '').join(' | ');
      expect(stopped).toContain(`${spent.toLocaleString('en-US')} tokens (input, output and cache writes; cache reads are not counted)`);
      expect(stopped).toContain(`${cap.toLocaleString('en-US')}-token cap the fill's settings declare for the whole run`);
      expect(resumed.state).toBe('completed_partial');
      // The resumed attempt asked the agent nothing: the whole cap was spent before it began.
      expect(observer.observations('prompt')).toHaveLength(1);
    } finally { await observer.close(); await owner.close(); }
  }, 120_000);

  test.each([
    ['a reading agent is cancelled on the new tokens it states and an independent unit publishes', 'unit-share', 2_000, 800],
    ['a cache-heavy final report spends only its new tokens and stops nothing', 'delayed-share', 600_000, 200_000],
  ] as const)('%s', async (_name, mode, tokenCap, pauseAfterTokens) => {
    const f = fixture(true);
    const manifest = parseDocument(readFolderManifestText(f.product));
    manifest.setIn(['plugins'], [{ id: 'agent-fill', version: 1, path: 'plugins/agent-fill', inputs: [], outputs: [], closure: ['plugins/agent-fill/contract.json', 'plugins/agent-fill/main.ts', 'plugins/agent-fill/plugin.json', 'plugins/agent-fill/prompt.md'] }]);
    manifest.setIn(['kinds', 'probe.summary', 'fields'], [{ name: 'id', type: 'text' }, { name: 'title', type: 'text' }]);
    manifest.setIn(['kinds', 'probe.summary', 'agent'], { plugin: 'agent-fill', fields: '*' });
    // A second kind the same agent fills: two planned agent units share the cap, and the reading one may not spend it all.
    manifest.setIn(['kinds', 'probe.reader'], { ...manifest.toJS().kinds['probe.summary'], id: 'probe.reader' });
    writeFolderManifest(f.product, manifest.toString());
    const closure = closureOf(join(f.product, 'plugins/agent-fill')).hash;
    writeFileSync(join(f.product, 'madarch/plugins.lock'), `plugins:
  - { id: agent-fill, version: 1.0.0, closure: ${closure}, path: plugins/agent-fill }
`);
    useRepositoryPlugins(f.product);
    const declarations = readKinds(f.product);
    expect(declarations.present).toBe(true);
    if (!declarations.present) throw new Error('the fixture manifest is absent');
    expect(declarations.manifest.findings).toEqual([]);
    execFileSync('git', ['-C', f.product, 'add', '-A']);
    execFileSync('git', ['-C', f.product, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'agent-bound kinds']);
    const contract = await readPinnedGraphContract(f.product);
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
    const reader = 'plugin-turns/agent-fill:probe.reader';
    const writer = 'plugin-turns/agent-fill:probe.summary';
    try {
      const run = await runFill({
        product: f.product, targets: { kinds: ['probe.reader', 'probe.summary'] }, database: owner,
        prepareContract: async (contract) => { await prepareStore(owner, { contract }); },
        home: f.home, releaseHashes: [...RELEASE_CLOSURE_HASHES, closure], steps: ['plugin-turns'],
        tokenCap, pauseAfterTokens, workers: 1,
        pluginAgent: {
          adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'graph', mode] },
          cwd: join(f.home, 'agent'),
          connect: connectAcpAgent,
        },
      });
      if (!run.ok) throw new Error(run.reason);
      const events = await readProgress(owner, run.runId);
      if (mode === 'delayed-share') {
        // 974,677 tokens reported, of which 960,384 are cache reads the provider re-sent: 14,293 new tokens of a
        // 600,000-token cap and a 300,000-token share. Nothing is stopped, and the run never says a bound was crossed.
        expect(run.state).toBe('completed_partial');
        expect(events.some(event => event.kind === 'run-paused')).toBe(false);
        expect(events.some(event => event.kind === 'run-token-overrun')).toBe(false);
        // The reading turn reports that it found no facts. Every read it took was one the share left open.
        expect(run.units.find(unit => unit.unitId === reader)).toMatchObject({ state: 'published', attempts: 1 });
        expect(events.find(event => event.kind === 'unit-progress' && event.unitId === reader)?.summary)
          .toContain('abstained: The agent found no facts.');
        expect(events.find(event => event.kind === 'unit-published' && event.unitId === writer)).toBeDefined();
        expect(await readAgentUsageRows(owner, run.runId, 'agent-fill:probe.reader')).toEqual([
          expect.objectContaining({ totalTokens: 974_677, cachedReadTokens: 960_384, stopped: null, stoppedScope: null }),
        ]);
        return;
      }
      const failed = events.findIndex(event => event.kind === 'unit-failed' && event.unitId === reader);
      const published = events.findIndex(event => event.kind === 'unit-published' && event.unitId === writer);
      expect(failed).toBeGreaterThanOrEqual(0);
      expect(published).toBeGreaterThan(failed);
      // The cut is the estimate of the text the agent streamed, before its report; the provider's later report corrects
      // the unit's spend to 40 new tokens and leaves the cancellation standing, with the estimate it was taken at. Two
      // planned agent units split a 2,000-token cap in half.
      const summary = events[failed]?.summary ?? '';
      expect(summary).toContain('spent 40 tokens (input, output and cache writes; cache reads are not counted) of its 1,000-token share');
      expect(Number((/The live estimate at cancellation was ([\d,]+) tokens/.exec(summary)?.[1] ?? '0').replaceAll(',', ''))).toBeGreaterThanOrEqual(1_000);
      expect(summary).toContain('Append the facts you can support to out/facts.jsonl now');
      expect(events.some(event => event.unitId === reader && event.summary.includes('abstained'))).toBe(false);
      expect(events.some(event => event.kind === 'run-paused')).toBe(false);
      // A stopped unit is not a failed run: the independent unit published, the reader's unit did not.
      expect(run.state).toBe('completed_partial');
      expect(run.units.find(unit => unit.unitId === reader)).toMatchObject({ state: 'failed' });
      expect(run.units.find(unit => unit.unitId === writer)).toMatchObject({ state: 'published' });
      // The usage rows are named by the meter's own unit id (`<plugin>:<kind>`), the progress events by the fill unit.
      expect(await readAgentUsageRows(owner, run.runId, 'agent-fill:probe.reader')).toEqual([
        expect.objectContaining({ totalTokens: 560, cachedReadTokens: 520, stopped: 'tokens', stoppedScope: 'unit' }),
      ]);
      expect(await readSummaryOpinions(owner, contract)).toEqual([{ title: 'Alpha and Beta', producer: 'agent-fill' }]);
    } finally { await owner.close(); }
  }, 120_000);

  test('a deterministic-only plugin still fills without configuring or starting any agent', async () => {
    const f = fixture(false);
    const contract = await readPinnedGraphContract(f.product);
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
    try {
      const run = await runFill({ sink: (event) => { if (event.kind === 'unit-failed' || event.kind === 'unit-blocked') console.error(event.summary); }, product: f.product, targets: { kinds: ['probe.summary'] }, tokenCap: 1000, database: owner, prepareContract: async (contract) => { await prepareStore(owner, { contract }); }, home: f.home, releaseHashes: [...RELEASE_CLOSURE_HASHES, f.closure], steps: ['plugin-turns'] });
      expect(run.ok).toBe(true);
      if (!run.ok) return;
      expect(run.state).toBe('succeeded');
      expect(run.units.some((unit) => unit.unitId === 'plugin-turns/probe-summary:probe.summary')).toBe(true);
      expect((await readSummaries(owner, contract)).map((row) => row.values.title)).toEqual(['Alpha and Beta']);
    } finally { await owner.close(); }
  }, 120_000);

  test('a unit with a malformed result reports partial coverage and retracts nothing', async () => {
    const f = fixture(true);
    const contract = await readPinnedGraphContract(f.product);
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
    try {
      const first = await runFill({ sink: () => undefined, product: f.product, targets: { kinds: ['probe.summary'] }, tokenCap: 1000, database: owner, prepareContract: async (contract) => { await prepareStore(owner, { contract }); }, home: f.home, releaseHashes: [...RELEASE_CLOSURE_HASHES, f.closure], steps: ['plugin-turns'], pluginAgent: {
        adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake] },
        connect: connectAcpAgent,
      } });
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(first.state).toBe('succeeded');
      // The agent now answers a collection that is no list. The documents moved, so the unit runs again.
      writeFileSync(f.fake, MALFORMED);
      writeFileSync(join(f.repo, 'docs/a.md'), 'Alpha, changed\n');
      execFileSync('git', ['-C', f.repo, 'add', '-A']);
      execFileSync('git', ['-C', f.repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'the documents moved']);
      const second = await runFill({ sink: () => undefined, product: f.product, targets: { kinds: ['probe.summary'] }, tokenCap: 1000, database: owner, prepareContract: async (contract) => { await prepareStore(owner, { contract }); }, home: f.home, releaseHashes: [...RELEASE_CLOSURE_HASHES, f.closure], steps: ['plugin-turns'], limits: { retryDelayMs: 0 }, pluginAgent: {
        adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake] },
        connect: connectAcpAgent,
      } });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      // One failed unit, the run partial, and the answer's malformed collection named in the run's own words.
      const unitId = 'plugin-turns/probe-summary:probe.summary';
      expect(second.units.find(unit => unit.unitId === unitId)?.attempts).toBe(1);
      expect((await readProducerOutcomes(owner, { runId: second.runId, unitId })).at(-1))
        .toMatchObject({ outcome: 'abstained', produced: 0, end: 'partial' });
      const events = await readProgress(owner, second.runId);
      expect(events.some(event => event.summary.startsWith('out/facts.jsonl:1 '))).toBe(true);
      // The producer's earlier entity stands: a malformed answer names nothing, so it retracts nothing.
      expect((await readSummaries(owner, contract)).map((row) => row.values.title)).toEqual(['Alpha and Beta']);
    } finally { await owner.close(); }
  }, 120_000);
});
