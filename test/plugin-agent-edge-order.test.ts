import { mcpHttpPeer } from './mcp-fixtures.js';
import { readFolderManifestText, starterManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
import { useRepositoryPlugins } from './enabled-plugins-fixture.js';
import { RELEASE_CLOSURE_HASHES } from '../src/plugin/release-closures.js';
/** Real sandboxed plugin turns and a fake ACP peer: no model, adapter install or credentials. */
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectAcpAgent } from '../src/fill/acp.js';
import type { PluginAgentReport } from '../src/plugin/agent.js';
import { parseDocument } from 'yaml';
import { readKinds } from '../src/product/manifest/kinds.js';
import { runFill } from '../src/fill/run.js';
import { readPinnedGraphContract } from '../src/product/fill-stages.js';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { readKindAssertions } from '../src/graph/records.js';
import { closureOf } from '../src/plugin/closure.js';
import { checkCgroupDelegation, cgroupParent } from '../src/plugin/cgroup.js';
import { sandboxSetupProblem } from '../src/plugin/sandbox.js';
import { createTestDatabaseOwner } from './test-database.js';
import { makeProduct } from './knowledge-fixture.js';
import { sha256Hex } from '../src/graph/digest.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { installsAgentQuestions } from '../src/graph/agent-journal.js';

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const sandboxProblem = process.env['MADARCH_PLUGIN_SANDBOX'] === 'off' && process.env['MADARCH_SANDBOX_REQUIRED'] !== '1' ? undefined : checkCgroupDelegation(cgroupParent())?.message ?? (await sandboxSetupProblem({ cgroupParent: cgroupParent() }))?.message;
if (sandboxProblem !== undefined && process.env['MADARCH_SANDBOX_REQUIRED'] === '1') throw new Error(sandboxProblem);

const fields = [
  { name: 'id', type: 'text', meaning: 'The stable summary identity.', example: 'joined', required: true },
  { name: 'title', type: 'text', meaning: 'The statement read from the documents.', example: 'Alpha and Beta', required: true, evidence: true },
];
const outputs = { vertices: [{ kind: 'probe.summary', key: ['id'], fields }], edges: [] };
const alphaContent = 'Alpha\n';
const alphaDigest = sha256Hex(Buffer.from(alphaContent));
const answer = { vertices: [{ kind: 'probe.summary', key: { id: 'joined' }, values: { title: 'Alpha and Beta' }, evidence: { target: { kind: 'system.content-snapshot', key: { digest: alphaDigest } }, path: 'docs/a.md', lineStart: 1, lineEnd: 1 } }], end: { state: 'complete' } };

/** Independent ACP framing; each assertion is conditional on actual host file answers. */
const FAKE = `import { createInterface } from 'node:readline';
${mcpHttpPeer}
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
let sequence = 0;
const pending = new Map();
const ask = (method, params) => new Promise((resolve) => { const id = 'fake-' + ++sequence; pending.set(id, resolve); send({id, method, params}); });
let servers = [];
const mcp = async (method, params) => {
  const server = servers.find((one) => typeof one.url === 'string');
  if (server === undefined) throw new Error('the session was given no MCP server: ' + JSON.stringify(servers));
  return await mcpPost(server, { jsonrpc: '2.0', id: ++sequence, method, params });
};
/** The unit's typed submission (ALX-2178, PR 1): its facts and its final marker, never the chat text. */
const tool = async (name, args) => {
  const reply = await mcp('tools/call', { name, arguments: args });
  return JSON.parse(((reply.result ?? {}).content ?? []).map((block) => block.text ?? '').join(''));
};
createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (!m.method) { pending.get(m.id)?.(m); pending.delete(m.id); return; }
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true, sse: true } } } });
  if (m.method === 'session/new') {
    servers = m.params.mcpServers ?? [];
    send({ id: m.id, result: { sessionId: 'fixture-session', models: { currentModelId: 'fixture-model', availableModels: [{ modelId: 'fixture-model', name: 'Fixture model' }] } } });
  }
  if (m.method === 'session/prompt') {
    const sessionId = m.params.sessionId;
    const read = async (path) => {
      if (process.argv[2] !== 'graph') return await ask('fs/read_text_file', { sessionId, path: '/repo/' + path });
      const target = { kind: 'code.file', key: { path }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'repo' } } } };
      const answer = await tool('read_text', { target, field: 'source' });
      return { result: { content: answer.data?.text }, error: answer.error };
    };
    const a = await read('docs/a.md');
    const b = await read('docs/b.md');
    const outside = process.argv[2] === 'graph' ? undefined : await read('absent.md');
    const write = await ask('fs/write_text_file', { sessionId, path: '/repo/docs/a.md', content: 'changed' });
    const ok = a.result?.content === 'Alpha\\n' && b.result?.content === 'Beta\\n' && (outside === undefined || outside.error) && write.error;
    // The agent's task names its kind, its fields and the edges it may state (the prompt carries no dump): a plugin's
    // own agent part answers its contract, and madarch's catalogue agent its task.
    const text = m.params.prompt[0].text;
    const task = JSON.parse(text.slice(text.lastIndexOf('Task: ') + 'Task: '.length));
    const contract = task.contract ?? {
      vertices: [{ kind: task.kind, key: task.key ?? [], fields: (task.fields ?? []).map((field) => ({ name: field.name, type: 'text' })) }],
      edges: task.relations ?? [],
    };
    const declared = contract.vertices[0];
    const kind = declared.kind;
    // The key and the field the task names are the contract's, not the fixture's: the agent states what it is asked for.
    const stated = (name, kindName) => name === 'repository' ? 'repo' : name === 'id' ? kindName : name;
    // The unit's own kind carries its contract's key; the other end is the fixture's, keyed by its kind's id.
    const keyOf = (kindName) => { const declaredKey = contract.vertices.find((one) => one.kind === kindName)?.key ?? ['id']; return Object.fromEntries(declaredKey.map((name) => [name, stated(name, kindName)])); };
    const key = keyOf(kind);
    const field = (declared.fields ?? []).find((one) => !(declared.key ?? []).includes(one.name));
    // A catalogue task names no field type: the agent states the key there, and the fields of a plugin's contract.
    const vertex = { kind, key, ...(field === undefined || task.contract === undefined ? {} : { values: { [field.name]: field.type === 'json' ? [] : stated(field.name, kind) } }), evidence: { target: { kind: 'system.content-snapshot', key: { digest: ${JSON.stringify(alphaDigest)} } }, path: 'docs/a.md', lineStart: 1, lineEnd: 1 } };
    // The fixture's own edge is the one this case is about: the agent states it in the turn of its later end.
    const edges = contract.edges.filter((edge) => edge.kind.startsWith('probe.')).map((edge) => ({ kind: edge.kind, from: { kind: edge.from, key: keyOf(edge.from) }, to: { kind: edge.to, key: keyOf(edge.to) }, evidence: vertex.evidence }));
    const result = ok ? { vertices: [vertex], edges, end: { state: 'complete' } } : { end: { state: 'partial', cause: JSON.stringify({ kind, a, b, outside, write }) } };
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 31, size: 1000 } } });
    const submitted = result.vertices?.length
      ? await tool('put_entities', { entities: result.vertices.map(({ kind, ...row }) => row) }) : undefined;
    if (result.edges?.length) await tool('put_relations', { relations: result.edges });
    const { state, ...end } = result.end;
    await tool('finish_fill', { status: state, ...end });
    if (process.argv[2] === 'third-party-questions') {
      if (!submitted?.data?.receipt) throw new Error('fixture submission was refused: ' + JSON.stringify(submitted));
      const listed = await mcp('tools/list', {});
      const tools = listed.result?.tools?.map(tool => tool.name) ?? [];
      if (!tools.includes('finish_fill') || tools.includes('open_question')) {
        throw new Error('wrong tools for a third-party plugin: ' + JSON.stringify(tools));
      }
    }
    send({ id: m.id, result: { stopReason: 'end_turn' } });
  }
});
`;

function fixture(agent: boolean, questions = false) {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-fill-'));
  roots.push(root);
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'docs'), { recursive: true });
  writeFileSync(join(repo, 'docs/a.md'), 'Alpha\n');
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
  writeFileSync(join(folder, 'plugin.json'), JSON.stringify({ name: 'probe-summary', version: '1.0.0', entry: 'main.ts', produces: [{ kind: 'probe.summary', fields: '*', reads: ['code.file'] }], runtime: { name: 'bun', version: Bun.version }, ...(agent ? { capabilities: ['agents'], agent: { prompt: 'prompt.md', acpReadFiles: true, roots: ['repo/docs'] } } : {}) }));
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
  - { name: code.contains, from: [code.repository, code.directory], to: [code.directory, code.file, code.gitlink], capability: git, cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } } }
  - { name: code.as-is, from: [code.repository], to: [code.commit], capability: git, cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } } }
plugins:
  - { id: probe-summary, version: 1, path: plugins/probe-summary, inputs: [code.file], outputs: [probe.summary], closure: [plugins/probe-summary/contract.json, plugins/probe-summary/main.ts, plugins/probe-summary/plugin.json, plugins/probe-summary/prompt.md] }
`;
  writeFolderManifest(product, manifestText);
  const manifest = parseDocument(readFolderManifestText(product));
  const starter = parseDocument(starterManifestText()).toJS();
  for (const key of ['catalog', 'value-types', 'groups', 'properties', 'purposes', 'roles']) manifest.set(key, starter[key]);
  // The engine reads files and repositories through its semantic roles, and the roles name the starter's edges
  // (madarch-64o5.74): without the bindings every file read fails at the manifest's first line.
  const bindings = starter['semantic-bindings'];
  manifest.set('semantic-bindings', {
    file: bindings.file,
    repository: bindings.repository,
    ...(questions ? { question: { ...bindings.question, edges: { about: bindings.question.edges.about } } } : {}),
  });
  const starterEdges = new Map((starter['edges'] as { name: string }[]).map((edge) => [edge.name, edge]));
  const edges = [...(manifest.toJS() as { edges: Record<string, unknown>[] }).edges, ...['code.file-repository', 'code.renamed-from', 'code.history'].map((name) => starterEdges.get(name))];
  if (questions) edges.push({ ...starterEdges.get('question-about'), to: ['probe.summary'] });
  manifest.setIn(['edges'], edges);
  for (const name of ['code.repository', 'product-profile', 'code.directory', 'code.file', 'code.gitlink', 'code.commit', 'code.author', 'code.blob', ...(questions ? ['question'] : [])]) {
    manifest.setIn(['kinds', name], starter.kinds[name]);
  }
  writeFolderManifest(product, manifest.toString());
  const closure = closureOf(folder).hash;
  writeFileSync(join(product, 'madarch/plugins.lock'), `plugins:\n  - { id: probe-summary, version: 1.0.0, closure: ${closure}, path: plugins/probe-summary }\n`);
  useRepositoryPlugins(product);
  const agentManifestFile = join(product, 'plugins/agent-fill/plugin.json');
  const agentManifest = JSON.parse(readFileSync(agentManifestFile, 'utf8'));
  // The fake grounds its answer in the immutable content snapshot the test publishes, so the agent declares that read
  // beside the files it reads (the host refuses an undeclared catalogue read, `src/plugin/fill-access.ts:29`).
  agentManifest.produces[0].reads = ['code.file', 'system.content-snapshot'];
  writeFileSync(agentManifestFile, JSON.stringify(agentManifest));
  git(product, 'add', '-A');
  git(product, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'plugin');
  const fake = join(root, 'fake-acp.ts');
  writeFileSync(fake, FAKE);
  return { root, home, product, repo, closure, fake, manifestText };
}

test('a third-party agent plugin receives no open_question tool even when the catalogue allows questions about its output', async () => {
  const f = fixture(true, true);
  const contract = await readPinnedGraphContract(f.product);
  expect(installsAgentQuestions(contract, 'probe.summary', 'question')).toBe(true);
  const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
  try {
    await prepareStore(owner, { contract });
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'system.content-snapshot', key: { digest: alphaDigest }, values: { content: alphaContent }, producer: 'fixture', producerVersion: '1' }], removals: [] });
    });
    const run = await runFill({
      sink: event => { if (event.kind === 'unit-failed' || event.kind === 'unit-blocked') console.error(event.summary); },
      product: f.product, targets: { kinds: ['probe.summary'], requested: ['probe.summary'] },
      tokenCap: 1_000, database: owner, prepareContract: async contract => { await prepareStore(owner, { contract }); },
      home: f.home, releaseHashes: [...RELEASE_CLOSURE_HASHES, f.closure], steps: ['plugin-turns'], unconfined: true,
      pluginAgent: { adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'third-party-questions'] }, connect: connectAcpAgent },
    });
    if (!run.ok || run.state !== 'succeeded') throw new Error(JSON.stringify(run));
    expect(run.units.find(unit => unit.unitId === 'plugin-turns/probe-summary:probe.summary')?.state).toBe('published');
  } finally { await owner.close(); }
}, 120_000);

describe.skipIf(sandboxProblem !== undefined)('catalogue agent dependency edges', () => {
  test('the first fill publishes an edge in its later endpoint turn', async () => {
    const f = fixture(true);
    const manifest = parseDocument(readFolderManifestText(f.product));
    const probeKind = (manifest.toJS() as { kinds: Record<string, Record<string, unknown>> }).kinds['probe.summary']!;
    manifest.deleteIn(['kinds', 'probe.summary']);
    for (const name of ['probe.a', 'probe.b']) manifest.setIn(['kinds', name], {
      ...probeKind, id: name,
      source: 'graph',
      agent: { plugin: 'agent-fill', fields: '*' },
      'derives-from': [name === 'probe.a' ? 'code.file' : 'probe.a'], key: ['id'],
      fields: [{ name: 'id', type: 'text', binding: { agent: 'Stable identity.' } }, { name: 'title', type: 'text', binding: { agent: 'The title.' } }],
    });
    // Every edge declares the words it reads as at each end, in both interface languages (catalogue R7).
    manifest.setIn(['edges'], [...(manifest.toJS() as { edges: Record<string, unknown>[] }).edges, { name: 'probe.link', from: ['probe.a'], to: ['probe.b'], capability: 'agent-fill', labels: { en: { out: 'links', in: 'linked from' }, ru: { out: 'ссылается на', in: 'упомянут' } }, cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } } }]);
    manifest.setIn(['plugins'], [{ id: 'agent-fill', version: 1, path: 'plugins/agent-fill', inputs: ['code.file'], outputs: [], closure: ['plugins/agent-fill/contract.json', 'plugins/agent-fill/main.ts', 'plugins/agent-fill/plugin.json', 'plugins/agent-fill/prompt.md'] }]);
    writeFolderManifest(f.product, manifest.toString());
    const closure = closureOf(join(f.product, 'plugins/agent-fill')).hash;
    writeFileSync(join(f.product, 'madarch/plugins.lock'), `plugins:\n  - { id: agent-fill, version: 1.0.0, closure: ${closure}, path: plugins/agent-fill }\n`);
    useRepositoryPlugins(f.product);
    const declarations = readKinds(f.product);
    if (!declarations.present) throw new Error('Missing manifest');
    expect(declarations.manifest.findings).toEqual([]);
    execFileSync('git', ['-C', f.product, 'add', '-A']);
    execFileSync('git', ['-C', f.product, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'dependent kinds']);
    const contract = await readPinnedGraphContract(f.product);
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: contract });
    try {
      const sessions: PluginAgentReport[] = [];
      await prepareStore(owner, { contract });
      await owner.transaction('write', async (tx) => {
        await bindTestWriteCapability(tx, contract);
        await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'system.content-snapshot', key: { digest: alphaDigest }, values: { content: alphaContent }, producer: 'fixture', producerVersion: '1' }], removals: [] });
      });
      const run = await runFill({ sink: (event) => { if (event.kind === 'unit-failed' || event.kind === 'unit-blocked') console.error(event.summary); }, product: f.product, tokenCap: 1000, database: owner, prepareContract: async (contract) => { await prepareStore(owner, { contract }); }, home: f.home, releaseHashes: [...RELEASE_CLOSURE_HASHES, closure], steps: ['plugin-turns'], pluginAgent: {
        adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'graph'] },
        connect: connectAcpAgent,
        onSession: (report) => sessions.push(report),
      } });
      expect(run.ok).toBe(true);
      if (!run.ok) throw new Error(JSON.stringify(run));
      if (run.state !== 'succeeded') throw new Error(JSON.stringify(run));
      // Schema 0039 keeps a relation's identity in `edge` and its currency in the `$exists` assertion, and the retired
      // `e_*` tables are dropped at installation: the live link is read like any other kind's records.
      const [links, sources, targets] = await owner.transaction('snapshot', async (tx) => [
        await readKindAssertions(tx, 'edge', 'probe.link', [], { contract }),
        await readKindAssertions(tx, 'vertex', 'probe.a', [], { contract }),
        await readKindAssertions(tx, 'vertex', 'probe.b', [], { contract }),
      ]);
      expect(links).toHaveLength(1);
      expect(links[0]!.from).toBe(sources.find((row) => row.key['id'] === 'probe.a')!.id);
      expect(links[0]!.to).toBe(targets.find((row) => row.key['id'] === 'probe.b')!.id);
      // The agent fills the two fixture kinds in dependency order and nothing of code.file: every field of a code kind
      // has its producer, and the state machines are a kind of their own (madarch-64o5.114). The manifest's product kind
      // carries agent-bound fields too, so its turn follows the fixture kinds.
      expect(sessions.map((session) => session.unitId)).toEqual(['agent-fill:probe.a', 'agent-fill:probe.b', 'agent-fill:product']);
    } finally { await owner.close(); }
  }, 120_000);
});
