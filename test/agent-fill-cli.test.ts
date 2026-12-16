/**
 * The agent fill reads the graph through madarch’s CLI (owner's decision, 2026-11-15): the task it is given is
 * the kind it fills and what that kind means, nothing of the graph stands in the prompt, and the agent's tool calls read
 * the folders, the files and their text from the graph. A scripted ACP agent stands in for the model: it speaks the
 * protocol, it calls the session's server, and it answers from what it read.
 *
 * The fixture publishes through the CLI from a confined ACP agent. The test collects its observations after exit.
 */
import { browserFetch } from './browser-session.js';
import { fillCliPeer } from './fill-cli-peer.js';
import { LONG_LINES, LONG_PATH, PINNED_PHRASE, PINNED_TEXT_CASE_TIMEOUT_MS, runReleasePinnedTextGate } from './fixtures/pinned-text-gate.js';
import { gitBlobIdOf } from '../src/knowledge/product-pinned-source.js';
import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectRecordingAgent } from './confined-agent-record.js';
import { readRunAgentExchanges } from '../src/fill/agent-exchange.js';
import { connectAcpAgent } from '../src/fill/acp.js';
import { runPublishedFixtureFill as runFill } from './fill-publication-fixture.js';
import { answerPluginGraphQuery, createPluginGraphCache, pluginGraphAnswerer, pluginTurnAuthority, type PluginTurnWiring } from '../src/fill/plugin-turns.js';
import { answerMembership } from '../src/fill/read-record.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { byCodePoint } from '../src/model/order.js';
import { readProgress, readRunPauseSetting, readUnitReads } from '../src/graph/fill-orchestration.js';
import { readUnitGraphUidIn } from '../src/graph/fill-state.js';
import { readUnitSubmissionReceipts } from '../src/graph/operation-host.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { readAgentUsageRows } from '../src/adapters/agent-usage.js';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { createTestDatabaseOwner, prepareTestStore } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { makeProduct } from './knowledge-fixture.js';
import { parse, stringify } from 'yaml';
import { CATALOG_FILES } from '../src/knowledge/catalog-assets.js';
import { createHash } from 'node:crypto';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { authoredEntity } from '../src/graph/authored.js';
import { personBinding } from '../src/graph/system-installation.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { startPreparedServer } from './prepared-server.js';
import { operations } from '../src/operations/registry.js';

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

/** The files the fixture repository holds, by folder: the agent reads these through the graph. */
const FILES: Readonly<Record<string, string>> = {
  'src/orders/create-order.ts': "export function createOrder(sku: string): string {\n  return `order:${sku}`;\n}\n",
  'src/orders/refund.ts': "export function refund(order: string): boolean {\n  return order !== '';\n}\n",
  'src/identity/login.ts': "export function login(user: string): string {\n  return `session:${user}`;\n}\n",
  'handbook/archive/releases.md': '# Old release notes\n',
  'handbook/overview.md': '# The product overview\n',
  ...Object.fromEntries(Array.from({ length: 12 }, (_, index) => [
    `handbook/assets-${index}/overview.png`, '\0fixture image',
  ])),
  'README.md': '# Orders and identity\n\nThe fixture product keeps orders and the people who place them.\n',
};

/**
 * A scripted ACP agent calls the fill and graph CLI. It reads the folders, the files and one file's text from the graph,
 * and answers with the kind its task names. Every turn is appended to the record file as one JSON line.
 */
const JOURNAL_MARKER = 'journal-private-fixture-marker';
const JOURNAL_QUERY = '{ allSystemAgentJournalEntry(first: 100) { totalCount edges { node { tool label state } } } allQuestion(first: 10) { totalCount edges { node { id question answer } } } }';

const FAKE = `import { createInterface } from 'node:readline';
${fillCliPeer}
import { appendFileSync } from 'node:fs';
const recordPath = 'fixture-observations.jsonl';
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
let sequence = 0;
const pending = new Map();
const ask = (method, params) => new Promise((resolve) => { const id = 'fake-' + ++sequence; pending.set(id, resolve); send({ id, method, params }); });
let clientCapabilities;
const calls = [];
const tool = async (name, args) => {
  const response = await invoke(name, args);
  calls.push({ tool: name, arguments: args, isError: response.failed, answer: response.text, bytes: Buffer.byteLength(response.text) });
  return response.data;
};
const capitalised = (word) => word.slice(0, 1).toUpperCase() + word.slice(1);
createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (!m.method) { pending.get(m.id)?.(m); pending.delete(m.id); return; }
  if (m.method === 'initialize') {
    clientCapabilities = m.params.clientCapabilities;
    send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    return;
  }
  if (m.method === 'session/new') {
    send({ id: m.id, result: { sessionId: 'graph-session', models: { currentModelId: 'fixture-model', availableModels: [{ modelId: 'fixture-model', name: 'Fixture model' }] } } });
    return;
  }
  if (m.method !== 'session/prompt') return;
  const prompt = (m.params.prompt ?? []).map((part) => String(part.text ?? '')).join('\\n');
  const task = JSON.parse(prompt.slice(prompt.lastIndexOf('Task: ') + 'Task: '.length));
  let answer;
  let tools;
  let source;
  let journal;
  let fileRead;
  try {
    tools = await advertisedCommands();
    await tool('ls', []);
    const batch = await tool('cat', ['src/orders/create-order.ts:1-2', 'src/identity/login.ts:1-2']);
    source = batch;
    const content = batch.data;
    await tool('grep', ['createOrder', 'src']);
    await tool('show', [task.kind]);
    const first = { path: 'src/orders/create-order.ts' };
    const areas = [
      { path: 'src/identity', repository: 'app', read: content.files[1] },
      { path: 'src/orders', repository: 'app', read: content.files[0] },
    ];
    const evidenceOf = (area) => {
      if (area.read.evidenceBase === undefined) throw new Error('The pinned source supplied no citation: ' + JSON.stringify(area.read));
      return { ...area.read.evidenceBase, lineStart: 1, lineEnd: 2 };
    };
    const domains = areas.map((area) => ({
      kind: 'domain',
      key: { name: capitalised(area.path.split('/').pop()) },
      values: { description: 'The area of the product that ' + area.path + ' answers for, read from its files: ' + unnumber(content.text).split('\\n')[0] },
      evidence: evidenceOf(area),
    }));
    const modules = areas.map((area) => ({
      kind: 'code.module',
      key: { name: area.path.split('/').pop() },
      values: { responsibility: 'The module held in ' + area.path + '.' },
      evidence: evidenceOf(area),
    }));
    const directoryOf = (area) => ({ kind: 'code.directory', key: { path: area.path }, keyEdges: { 'code.directory-repository': { kind: 'code.repository', key: { name: area.repository } } } });
    const edges = domains.map((domain) => ({
      kind: 'domain.covers-folder',
      from: { kind: 'domain', key: domain.key },
      to: directoryOf(areas.find((area) => capitalised(area.path.split('/').pop()) === domain.key.name)),
      evidence: domain.evidence,
    }));
    answer = task.kind === 'domain'
      ? { vertices: domains, edges, end: { state: 'complete' } }
      : { vertices: modules.map((module, index) => ({ ...module, requiredRelations: [
        { kind: 'code.module-folder', side: 'from', target: directoryOf(areas[index]) },
        { kind: 'domain.covers', side: 'to', target: { kind: 'domain', key: domains[index].key } },
      ] })), edges: [], end: { state: 'complete' } };
    if (process.argv[2] === 'journal' && task.kind === 'domain') {
      fileRead = await ask('fs/read_text_file', { sessionId: m.params.sessionId, path: '/app/' + first.path, line: 1, limit: 1 });
      const outside = await tool('open_question', { target: { uid: '00000000-0000-4000-8000-000000000001' }, question: 'Is this in scope?' });
      if (outside.error?.code !== 'TARGET_UNAVAILABLE') throw new Error('The hidden target was not refused');
      const context = prompt.split('\\n').find(line => line.startsWith('Product context: '));
      if (!context) throw new Error('The unit has no bound product parent in its prompt');
      const parent = JSON.parse(context.slice('Product context: '.length));
      const shown = await tool('show', [parent.kind]);
      if (!shown.data?.text.startsWith(parent.kind)) throw new Error('The bound product kind could not be read');
      const file = { kind: 'code.file', key: { path: first.path }, keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'app' } } } };
      const asked = { target: file, question: 'Can you confirm the fact about this entity?' };
      const extra = await tool('open_question', { ...asked, answer: 'unexpected' });
      if (extra.error?.code !== 'INVALID_ARGUMENT') throw new Error('A question accepted an answer');
      const opened = (await tool('open_question', asked)).data;
      const repeated = (await tool('open_question', { ...asked, question: ' Can  you confirm the fact about this entity? ' })).data;
      if (!opened?.uid || repeated?.uid !== opened.uid || repeated.status !== 'exists') throw new Error('Question replay failed: ' + JSON.stringify(opened));
      const update = (update) => send({ method: 'session/update', params: { sessionId: m.params.sessionId, update } });
      update({ sessionUpdate: 'tool_call', toolCallId: 'unverified', title: '${JOURNAL_MARKER}', status: 'completed' });
      update({ sessionUpdate: 'plan', entries: Array.from({ length: 319 }, () => ({ content: '${JOURNAL_MARKER}', priority: 'medium', status: 'pending' })) });
      journal = { opened };
      answer = { vertices: domains, edges, end: { state: 'complete' } };
    }
    if (process.argv[2] === 'journal' && task.kind === 'code.module') {
      const shown = await tool('show', ['question']);
      if (!shown.data?.text.startsWith('question\\n')) throw new Error('The next agent could not read question context');
    }
    // The malformed mode: the entries the agent got right stand beside entries no contract can take — an undeclared
    // field, an undeclared kind, evidence at a file the graph does not hold, and an edge of no declared kind (owner's
    // rule, 2026-11-15: a produced result is never discarded, entry by entry).
    if (process.argv[2] === 'malformed' && task.kind === 'domain') {
      answer.vertices.push(
        { kind: 'domain', key: { name: 'Ghost' }, values: { colour: 'red' }, evidence: domains[0].evidence },
        { kind: 'nonsense', key: { name: 'Nothing' }, values: {}, evidence: domains[0].evidence },
        { kind: 'domain', key: { name: 'Absent' }, values: { description: 'read from a file that is not there' }, evidence: { path: 'README.md', lineStart: 1, lineEnd: 1, quote: '# Orders and identity' } },
      );
      answer.vertices.push({ ...domains[0], key: { name: 'Wrong quote' }, evidence: { ...domains[0].evidence, quote: 'Wrong quote' } });
    }
  } catch (error) {
    answer = { vertices: [], edges: [], end: { state: 'partial', cause: String(error) } };
  }
  const mode = process.argv[2];
  let submission;
  if (mode === 'malformed' && task.kind === 'domain') {
    const { end, ...facts } = answer;
    const help = await runCli(['submit', '--help']);
    if (help.code !== 0 || !help.text.includes('factId')) throw new Error('submit help omits the correction contract');
    const broken = await invoke('submit', '{"vertices":');
    if (!broken.failed || broken.data.items !== undefined) throw new Error('broken JSON was recorded');
    const existing = { ...facts.vertices[0], key: { name: 'Existing' } };
    facts.vertices.push(existing, { ...existing, values: {} });
    const original = await invoke('submit', facts);
    const bad = original.data.items.find(item => item.list === 'vertices' && item.index === 2);
    const descriptions = ['First correction.', 'Second correction.'];
    const attempts = await Promise.all(descriptions.map(description => invoke('submit', { vertices: [{
      kind: 'domain', key: { name: 'Recovered' }, values: { description },
      evidence: facts.vertices[0].evidence, factId: bad.factId,
    }] })));
    const winningIndex = attempts.findIndex(receipt => receipt.data.items[0].status === 'accepted');
    const correction = attempts[winningIndex];
    const losingCorrection = attempts.find(receipt => receipt.data.items[0].status === 'rejected');
    const replay = await invoke('submit', facts);
    const later = original.data.items.find(item => item.list === 'vertices' && item.index === 3);
    const [delayed, duplicate] = await Promise.all([
      invoke('submit', { vertices: [{
        kind: 'domain', key: { name: 'Delayed' }, values: { description: 'An independently corrected fact.' },
        evidence: facts.vertices[0].evidence, factId: later.factId,
      }] }),
      invoke('submit', { vertices: [{ ...existing, values: { description: 'An established fact.' } }] }),
    ]);
    const closing = await invoke('submit', { end });
    const finalized = await invoke('submit', { end: { state: 'partial', cause: 'A different marker.' } });
    submission = { original: original.data, correction: correction.data, losingCorrection: losingCorrection.data, winningDescription: descriptions[winningIndex],
      replay: replay.data, delayed: delayed.data, duplicate: duplicate.data, closing: closing.data, finalized: finalized.data };
  } else {
    const result = await submitFixtureFacts(mode === 'none' ? { end: { state: 'complete' } } : answer);
    if (result.failed) throw new Error(result.text);
  }
  appendFileSync(recordPath, JSON.stringify({ prompt, task, tools, calls, answer, source, journal, clientCapabilities, fileRead, submission }) + '\\n');
  if (process.argv[2] === 'journal' && task.kind === 'domain') {
    // Observed cache-heavy turn, replayed as a provider report with no model call.
    send({ id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 43319, outputTokens: 8129, cachedWriteTokens: 0, cachedReadTokens: 463872, totalTokens: 515320 } } });
    return;
  }
  // Two reports of the same size: cache-heavy re-sent a million cached tokens, while new-heavy states new input.
  const cachedReadTokens = process.argv[3] === 'cache-heavy' ? 1_000_000 : 0;
  const inputTokens = process.argv[3] === 'new-heavy' ? 1_000_000 : 300;
  send({ id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens, outputTokens: 150, cachedWriteTokens: 10, cachedReadTokens, totalTokens: inputTokens + 160 + cachedReadTokens } } });
});
`;

/** The product, its linked fixture repository and the scripted agent. */
function fixture(journal = false, files: Readonly<Record<string, string>> = FILES, excludedPath?: string) {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-graph-'));
  roots.push(root);
  const repository = join(root, 'app');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(repository, path, '..'), { recursive: true });
    writeFileSync(join(repository, path), content);
  }
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  git(repository, 'init', '-q', '-b', 'main');
  git(repository, 'add', '-A');
  git(repository, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'the fixture code');
  const home = join(root, 'home');
  const product = makeProduct(home, 'graph-agent', repository, 'app');
  // The fixture tests these relations explicitly; the starter catalogue need not offer them to a new product.
  const metadataPath = join(product, 'madarch/catalog.yaml');
  const metadata = parse(readFileSync(metadataPath, 'utf8'));
  const catalogue = parse(CATALOG_FILES['catalog.yaml']!);
  const relations = ['domain.covers-folder', 'domain.covers', 'module.depends-on', 'code.module-folder', ...(journal ? ['question-about'] : [])];
  metadata.edges = [...metadata.edges.filter((edge: { name: string }) => !relations.includes(edge.name) && !['domain.contains', 'code.module.contains', 'class-diagram-module', 'component.implemented-by'].includes(edge.name)),
    ...catalogue.edges.filter((edge: { name: string }) => relations.includes(edge.name))];
  const incomingModuleLink = metadata.edges.find((edge: { name: string }) => edge.name === 'domain.covers');
  incomingModuleLink.cardinality.to.min = 1;
  const moduleEdges = metadata['semantic-bindings']?.['development.module']?.edges as Record<string, { kind: string }> | undefined;
  const keptEdges = new Set(metadata.edges.map((edge: { name: string }) => edge.name));
  if (moduleEdges !== undefined) {
    for (const [slot, edge] of Object.entries(moduleEdges)) {
      if (!keptEdges.has(edge.kind)) delete moduleEdges[slot];
    }
  }
  writeFileSync(metadataPath, stringify(metadata));
  const domainPath = join(product, 'madarch/kinds/strategy/product/domain.yaml');
  const domain = parse(readFileSync(domainPath, 'utf8'));
  domain['derives-from'] = [...new Set([...(domain['derives-from'] ?? []), 'code.directory'])];
  domain.binding = { agent: 'Identify an area by its shared responsibilities.' };
  const description = domain.fields.find((field: { name: string }) => field.name === 'description');
  if (description !== undefined) description.binding = { agent: 'Describe the shared responsibility in one sentence.' };
  domain.description.en = 'A domain is an area of the business with its own responsibilities and language.';
  writeFileSync(domainPath, stringify(domain));
  if (excludedPath !== undefined) {
    const fileKindPath = join(product, 'madarch/kinds/code/structure/code.file.yaml');
    const fileKind = parse(readFileSync(fileKindPath, 'utf8'));
    fileKind.exclude = [...(fileKind.exclude ?? []), excludedPath];
    writeFileSync(fileKindPath, stringify(fileKind));
  }
  const modulePath = join(product, 'madarch/kinds/code/structure/code.module.yaml');
  const module = parse(readFileSync(modulePath, 'utf8'));
  module['derives-from'] = [...new Set([...(module['derives-from'] ?? []), 'domain'])];
  writeFileSync(modulePath, stringify(module));
  git(product, 'add', '-A');
  git(product, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'the product');
  const fake = join(root, 'fake-acp.ts');
  writeFileSync(fake, FAKE);
  return { root, repository, home, product, fake, record: join(root, 'turns.jsonl') };
}

describe('the agent fill reads the graph through the madarch CLI', () => {
  test('a missing-kind unit receives no plugin authority', () => {
    expect(pluginTurnAuthority({} as PluginTurnWiring, 'missing:domain')).toBeUndefined();
  });

  test('domain and code.module are filled from the graph, the task is the kind and no path, and the agent reads with tools', async () => {
    const f = fixture(true);
    const declarations = readKinds(f.product);
    expect(declarations.present).toBe(true);
    if (!declarations.present) return;
    expect(declarations.manifest.findings).toEqual([]);
    const knowledgeRoot = knowledgeRootOf(f.home);
    const owner = await createTestDatabaseOwner({
      store: storeDatabasePath(productStoreFolder(f.product, knowledgeRoot)),
      graphContract: await readPinnedGraphContract(f.product),
    });
    try {
      const run = await runFill({
        runId: 'fixture-graph-agent',
        sink: (event) => { if (event.kind === 'unit-failed' || event.kind === 'unit-blocked') console.error(event.summary); },
        product: f.product, targets: { kinds: ['domain', 'code.module'], requested: ['domain', 'code.module'] },
        tokenCap: 3_000_000, pauseAfterTokens: 200_000, database: owner,
        prepareContract: async (contract) => { await prepareTestStore(owner, { contract }); },
        home: f.home, steps: ['plugin-turns'], workers: 1,
        // The fill's own choice, never the test process's environment: a leaked variable would run every later plugin
        // of the run unconfined (decision 0038).
        unconfined: true,
        pluginAgent: {
          adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'journal'] },
          connect: connectRecordingAgent(f.record),
        },
      });
      expect(run.ok).toBe(true);
      if (!run.ok) return;
      expect(run.state, JSON.stringify({ settled: run.settled, units: run.units.map(unit => [unit.unitId, unit.state]) })).toBe('succeeded');
      expect(run.units.filter((unit) => unit.unitId === 'plugin-turns/agent-fill:domain' || unit.unitId === 'plugin-turns/agent-fill:code.module').map((unit) => [unit.unitId, unit.state] as const).sort((left, right) => byCodePoint(left[0], right[0]))).toEqual([['plugin-turns/agent-fill:code.module', 'published'], ['plugin-turns/agent-fill:domain', 'published']]);

      // What the agent was given: the kind and what it means, and nothing of the graph.
      const turns = readFileSync(f.record, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as {
        prompt: string; task: { kind: string; what: string; fields: { name: string; meaning: string }[]; relations: { kind: string }[] };
        tools: string[]; calls: { tool: string; arguments: unknown; isError: boolean; answer: string; bytes: number }[]; answer: { vertices: unknown[]; edges: unknown[]; end: { state: string } };
        source: unknown;
        clientCapabilities: unknown;
        fileRead?: { error?: { message: string }; result?: unknown };
        journal?: { targetUid: string; opened: { uid: string } };
      });
      const domainTurn = turns.find((turn) => turn.task.kind === 'domain');
      const moduleTurn = turns.find((turn) => turn.task.kind === 'code.module');
      if (domainTurn === undefined || moduleTurn === undefined) throw new Error(`the fill ran no turn for both kinds: ${JSON.stringify(turns.map((turn) => turn.task.kind))}`);
      expect(moduleTurn.task).toMatchObject({ requiredRelations: expect.arrayContaining([
        { kind: 'code.module-folder', side: 'from', targetKinds: ['code.directory'], discriminatorRequired: false },
      ]) });
      const exchanges = readRunAgentExchanges(join(f.home, 'traces'), 'fixture-graph-agent').units;
      expect(exchanges.find(exchange => exchange.unit.endsWith(':domain'))?.opened.map(open => open.path ?? null))
        .toEqual(expect.arrayContaining(['src/orders/create-order.ts', 'src/identity/login.ts']));
      expect(domainTurn.fileRead?.result).toBeUndefined();
      expect(JSON.stringify(domainTurn.fileRead?.error)).toContain('read pinned code with madarch ls, cat and grep');
      for (const turn of [domainTurn, moduleTurn]) {
        expect(turn.clientCapabilities).toMatchObject({ fs: { readTextFile: false, writeTextFile: false }, terminal: false });
        // English only, no path and no list of files: the prompt is the role, the tools and the task.
        expect(turn.prompt).not.toContain('Files available');
        expect(turn.prompt).not.toContain('Output contract');
        expect(turn.prompt).not.toContain('**/*');
        expect(turn.prompt).not.toContain('docs/');
        expect(turn.prompt).not.toMatch(/[\u0400-\u04FF]/u);
        expect(Math.ceil(turn.prompt.length / 4)).toBeLessThan(2000);
        // The tools are madarch's graph server's own, and the agent read the graph with them.
        expect(turn.tools).toEqual(['submit', 'ls', 'cat', 'grep', 'show', 'open_question', 'report_problem']);
        expect(turn.calls.slice(0, 3).map((call) => call.tool)).toEqual(['ls', 'cat', 'grep']);
        for (const section of ['Languages:', 'Files by type:', 'Top folders:', 'Entities by kind:', 'Filled dependencies:', 'Relation constraints:', 'Example:']) {
          expect(turn.prompt).toContain(section);
        }
        expect(turn.prompt).toContain('madarch submit --stdin');
        expect(turn.prompt).not.toMatch(/madarch (describe|graph schema|fill unit (put|finish))/u);
        expect(turn.prompt).not.toContain('src/orders/create-order.ts');
        expect(turn.calls.some((call) => call.answer.includes('src/orders'))).toBe(true);
        expect(turn.calls.some((call) => call.answer.includes('createOrder'))).toBe(true);
        for (const call of turn.calls) {
          const operation = operations.find(entry => entry.tool === call.tool);
          expect(operation, `No registry operation for ${call.tool}`).toBeDefined();
          const wire = JSON.parse(call.answer);
          const schema = call.isError ? operation!.error : operation!.output;
          const parsed = schema.safeParse(wire);
          expect(parsed.success, `${operation!.id}: ${JSON.stringify(parsed)}`).toBe(true);
        }
        const failedCalls = turn.calls.filter(call => call.isError);
        expect(failedCalls.map(call => call.tool), JSON.stringify(failedCalls)).toEqual(turn === domainTurn ? ['open_question', 'open_question'] : []);
        // Query.source answered the file's own bytes from the pinned commit, not from a working copy.
        const read = turn.source as { data: { text: string; files: { evidenceBase: { digest: string } }[] } };
        expect(read.data.text).toContain('export function');
        expect(read.data.files).toHaveLength(2);
        expect(turn.answer.end.state).toBe('complete');
      }
      expect(moduleTurn.calls.find(call => call.tool === 'show' && call.answer.includes('question'))?.answer).not.toContain(JOURNAL_MARKER);
      const appFolder = join(f.root, 'wiki');
      mkdirSync(appFolder);
      writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Fixture wiki</title>');
      const server = await startPreparedServer({ productFolder: f.product, knowledgeRoot, appFolder, port: 0 });
      try {
        const response = await browserFetch(`${server.url}/graphql`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: JOURNAL_QUERY }),
        });
        expect(response.status).toBe(200);
        const body = await response.text();
        expect(body).not.toContain(JOURNAL_MARKER);
        const result = JSON.parse(body);
        expect(result.errors).toBeUndefined();
        expect(result.data.allQuestion.edges).toContainEqual({ node: {
          id: domainTurn.journal?.opened.uid, question: 'Can you confirm the fact about this entity?', answer: null,
        } });
      } finally {
        await server.stop();
      }
      const recorded = await owner.transaction('snapshot', async tx => {
        const question = await tx.query<{ kind: string; target: string }>(`
          SELECT kind.name AS kind, target.uid::text AS target FROM edge e
          JOIN entity kind ON kind.id=e.entity_id JOIN node origin ON origin.id=e.from_node JOIN node target ON target.id=e.to_node
          WHERE origin.uid=$1::uuid AND kind.name IN ('question-about', 'system.agent-journal-question-attempt') ORDER BY kind.name`,
          [domainTurn.journal?.opened.uid]);
        const author = await tx.query<{ kind: string }>(`
          SELECT DISTINCT kind.name AS kind FROM node q JOIN edge about ON about.to_node=q.id
          JOIN assertion_vertex_subject s ON s.subject_edge_id=about.id JOIN edge e ON e.from_node=s.assertion_id
          JOIN entity relation ON relation.id=e.entity_id AND relation.name='system.assertion-author'
          JOIN node author ON author.id=e.to_node JOIN entity kind ON kind.id=author.entity_id WHERE q.uid=$1::uuid`,
          [domainTurn.journal?.opened.uid]);
        const reads = await tx.query<{ path: string; property: string; uid: string }>(`
          SELECT DISTINCT file.key->>'path' AS path, a.property, target.uid::text AS uid FROM edge entry
          JOIN entity ek ON ek.id=entry.entity_id AND ek.name='system.agent-journal-entry-assertion'
          JOIN node target ON target.id=entry.to_node
          JOIN assertion a ON a.assertion_id=entry.to_node JOIN assertion_vertex_subject s ON s.assertion_id=a.assertion_id
          JOIN edge subject ON subject.id=s.subject_edge_id JOIN node file ON file.id=subject.to_node`);
        return { question: question.rows, author: author.rows, reads: reads.rows };
      });
      expect(recorded.question.map(row => row.kind)).toEqual(['question-about', 'system.agent-journal-question-attempt']);
      expect(recorded.question[0]?.target).toEqual(expect.any(String));
      expect(recorded.author).toEqual([{ kind: 'agent' }]);
      expect(recorded.reads.sort((left, right) => byCodePoint(left.path, right.path))).toEqual([
        { path: 'src/identity/login.ts', property: 'blob', uid: expect.any(String) },
        { path: 'src/orders/create-order.ts', property: 'blob', uid: expect.any(String) },
      ]);
      const domainUnit = run.units.find(unit => unit.unitId === 'plugin-turns/agent-fill:domain')!;
      const dependencies = await readUnitReads(owner, domainUnit.unitId, domainUnit.generation);
      const blobRead = dependencies.find(read => {
        const request = JSON.parse(read.query);
        return request.method === 'valueWithAssertion' && request.args[1]?.path === 'src/orders/create-order.ts';
      });
      expect(blobRead).toBeDefined();
      const request = JSON.parse(blobRead!.query);
      expect(request.args.slice(0, 3)).toEqual(['code.file', { path: 'src/orders/create-order.ts' }, 'blob']);
      expect(request.args[4]).toBeDefined();
      const cache = createPluginGraphCache();
      const wiring = { owner, manifest: declarations.manifest, contract: graphContractOf(declarations.manifest) };
      const reader = pluginGraphAnswerer(wiring, cache);
      await reader.files('**/*', request.args[4]);
      const txSpy = spyOn(owner, 'transaction');
      try {
        const replayed = await answerPluginGraphQuery(pluginGraphAnswerer(wiring, cache), blobRead!.query);
        expect(replayed).toEqual([{
          value: gitBlobIdOf(FILES['src/orders/create-order.ts']!),
          assertionUid: recorded.reads.find(read => read.path === 'src/orders/create-order.ts')!.uid,
        }]);
        expect(answerMembership(blobRead!.query, replayed)).toBe(blobRead!.membership);
        expect(txSpy).not.toHaveBeenCalled();
      } finally {
        txSpy.mockRestore();
      }
      const person = await personBinding(owner, graphContractOf(declarations.manifest), 'Fixture editor');
      const edited = await owner.transaction('write', tx =>
        authoredEntity(tx, declarations.manifest, 'fixture', person, 'edit', 'question', {
          uid: domainTurn.journal!.opened.uid, values: { answer: 'Confirmed by the maintainer.' },
        }));
      expect(edited.entity?.values['answer']).toBe('Confirmed by the maintainer.');
      expect(edited.entity?.assertions).toContainEqual(expect.objectContaining({ property: 'answer', author: person.principalUid }));

      expect(domainTurn.prompt).toContain('Identify an area by its shared responsibilities.');
      expect(domainTurn.prompt).toContain('Describe the shared responsibility in one sentence.');
      expect(moduleTurn.prompt).not.toContain('guidance');
      expect(moduleTurn.prompt).toMatch(/Filled dependencies: .*"kind":"domain"/u);
      expect(domainTurn.task.what).toContain('area of the business');
      expect(domainTurn.task.fields.map((field) => field.name)).toEqual(['name', 'description', 'type']);
      // An edge between two kinds one agent fills belongs to the later unit's turn: the domain turn owns the edge to
      // the folder, which the repository plugins fill, and the module's turn owns the edge to the module.
      expect(domainTurn.task.relations.map((relation) => relation.kind)).toEqual(['domain.covers-folder']);
      expect(moduleTurn.task.fields.map((field) => field.name)).toEqual(['name', 'responsibility']);
      // The module's turn owns the edge from a domain to the module, as the later of the two agent-filled kinds' turns.
      expect(moduleTurn.task.relations.map((relation) => relation.kind)).toEqual(['domain.covers', 'module.depends-on', 'code.module-folder']);

      // What the graph holds: the domains with the folders they cover, and the modules with their folders.
      const graph = async (query: string) => await executeGraphql(owner, { manifest: declarations.manifest, folder: f.product }, { query });
      type Covered = { edges: { node: { node: { kind: string; path: string } } }[] };
      const domains = await graph('{ allDomain(first: 10, orderBy: [{field: name}]) { edges { node { name description domainCoversFolder(first: 10) { edges { node { node { kind ... on KindCodeDirectory { path } } } } } } } } }');
      expect(domains.status).toBe(200);
      const domainRows = (domains.body as { data: { allDomain: { edges: { node: { name: string; description: string; domainCoversFolder: Covered } }[] } } }).data.allDomain.edges.map((edge) => edge.node);
      expect(domainRows.map((node) => [node.name, node.domainCoversFolder.edges.map((held) => [held.node.node.kind, held.node.node.path])])).toEqual([['Identity', [['code.directory', 'src/identity']]], ['Orders', [['code.directory', 'src/orders']]]]);
      expect(domainRows[0]?.description).toContain('area of the product');
      type RepositoryNode = { id: string; path: string; codeDirectoryRepository: { edges: { node: { node: { name: string } } }[] } };
      const directories = await graph('{ allCodeDirectory(first: 10, where: {path: {_like: "src/%"}}) { edges { node { id path codeDirectoryRepository(first: 1) { edges { node { node { ... on KindCodeRepository { name } } } } } } } } }');
      expect(directories.status).toBe(200);
      const directoryRows = (directories.body as { data: { allCodeDirectory: { edges: { node: RepositoryNode }[] } } }).data.allCodeDirectory.edges.map((edge) => edge.node);
      const modules = await graph('{ allCodeModule(first: 10, orderBy: [{field: name}]) { edges { node { name responsibility codeModuleFolder(first: 10) { edges { node { node { id ... on KindCodeDirectory { path } } } } } domainCoversOf(first: 10) { edges { node { node { ... on KindDomain { name } } } } } } } } }');
      expect(modules.status).toBe(200);
      type ModuleRow = {
        name: string; responsibility: string;
        codeModuleFolder: { edges: { node: { node: { id: string; path: string } } }[] };
        domainCoversOf: { edges: { node: { node: { name: string } } }[] };
      };
      const moduleRows = (modules.body as { data: { allCodeModule: { edges: { node: ModuleRow }[] } } }).data.allCodeModule.edges.map((edge) => edge.node);
      expect(moduleRows.map((node) => [node.name, node.codeModuleFolder.edges.map((edge) => [directoryRows.find((directory) => directory.id === edge.node.node.id)?.codeDirectoryRepository.edges[0]?.node.node.name, edge.node.node.path]), node.responsibility])).toEqual([['identity', [['app', 'src/identity']], 'The module held in src/identity.'], ['orders', [['app', 'src/orders']], 'The module held in src/orders.']]);
      expect(moduleRows.map(node => node.domainCoversOf.edges.map(edge => edge.node.node.name))).toEqual([['Identity'], ['Orders']]);
      // Every entity names the graph file its fact rests on: the file the agent read through the server.
      const evidence = await graph('{ allDomain(first: 10, orderBy: [{field: name}]) { edges { node { name descriptionAssertions { selected evidence { locator target { kind ... on KindCodeBlob { digest } } } } } } } }');
      expect(evidence.status).toBe(200);
      const blobs = await graph('{ allCodeBlob(first: 10, where: {digest: {_in: ' + JSON.stringify(Object.entries(FILES).filter(([path]) => path.startsWith('src/')).map(([, content]) => createHash('sha256').update(content).digest('hex'))) + '}}) { edges { node { digest codeBlobAbout(first: 10) { edges { node { node { id ... on KindCodeFile { path } } } } } } } } }');
      expect(blobs.status).toBe(200);
      const files = await graph('{ allCodeFile(first: 10, where: {path: {_like: "src/%"}}) { edges { node { id path codeFileRepository(first: 1) { edges { node { node { ... on KindCodeRepository { name } } } } } } } } }');
      expect(files.status).toBe(200);
      type FileNode = { id: string; path: string; codeFileRepository: { edges: { node: { node: { name: string } } }[] } };
      const fileRows = (files.body as { data: { allCodeFile: { edges: { node: FileNode }[] } } }).data.allCodeFile.edges.map((edge) => edge.node);
      type BlobNode = { digest: string; codeBlobAbout: { edges: { node: { node: { id: string; path: string } } }[] } };
      const blobRows = (blobs.body as { data: { allCodeBlob: { edges: { node: BlobNode }[] } } }).data.allCodeBlob.edges.map((edge) => edge.node);
      type Ground = { locator: { path: string; lineStart: number; lineEnd: number }; target: { kind: string; digest: string } };
      const evidenceRows = (evidence.body as { data: { allDomain: { edges: { node: { name: string; descriptionAssertions: { selected: boolean; evidence: Ground[] }[] } }[] } } }).data.allDomain.edges.map(({ node }) => ({ name: node.name, evidence: node.descriptionAssertions.filter((assertion) => assertion.selected).flatMap((assertion) => assertion.evidence.map((ground) => ({
        kind: ground.target.kind, digest: ground.target.digest, path: ground.locator.path, lineStart: ground.locator.lineStart, lineEnd: ground.locator.lineEnd,
        files: blobRows.find((blob) => blob.digest === ground.target.digest)?.codeBlobAbout.edges.map((edge) => ({ path: edge.node.node.path, repository: fileRows.find((file) => file.id === edge.node.node.id)?.codeFileRepository.edges[0]?.node.node.name })),
      }))) }));
      expect(evidenceRows).toEqual([
        { name: 'Identity', evidence: [{ kind: 'code.blob', digest: createHash('sha256').update(FILES['src/identity/login.ts']!).digest('hex'), path: 'src/identity/login.ts', lineStart: 1, lineEnd: 2, files: [{ repository: 'app', path: 'src/identity/login.ts' }] }] },
        { name: 'Orders', evidence: [{ kind: 'code.blob', digest: createHash('sha256').update(FILES['src/orders/create-order.ts']!).digest('hex'), path: 'src/orders/create-order.ts', lineStart: 1, lineEnd: 2, files: [{ repository: 'app', path: 'src/orders/create-order.ts' }] }] },
      ]);
    } finally {
      await owner.close();
    }
  }, 300_000);

  test.skipIf(process.platform !== 'linux')('path reads and their citations survive fill through REST, CLI and bwrap', async () => {
    const sourcePath = 'src/orders/settlement.txt';
    const source = `Settlement routine\n${PINNED_PHRASE}\n`;
    const f = fixture(false, { 'README.md': FILES['README.md']!, [sourcePath]: source, [LONG_PATH]: LONG_LINES.join('\n') + '\n' });
    symlinkSync('settlement.txt', join(f.repository, 'src/orders/link.txt'));
    execFileSync('git', ['-C', f.repository, 'add', 'src/orders/link.txt']);
    execFileSync('git', ['-C', f.repository, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '-qm', 'Add a symbolic link']);
    writeFileSync(join(f.repository, 'src/orders/new-untracked.txt'), 'Not part of the pin');
    writeFileSync(join(f.repository, sourcePath), 'Uncommitted replacement\n');
    const knowledgeRoot = knowledgeRootOf(f.home);
    const store = productStoreFolder(f.product, knowledgeRoot);
    const owner = await createTestDatabaseOwner({
      store: storeDatabasePath(store),
      graphContract: await readPinnedGraphContract(f.product),
    });
    try {
      await runReleasePinnedTextGate({ ...f, store }, owner, async () => {
        const declarations = readKinds(f.product);
        if (!declarations.present) throw new Error(`${f.product}:1: The fixture has no graph catalogue.`);
        const result = await executeGraphql(owner, { manifest: declarations.manifest, folder: f.product }, {
          query: `{
            allDomain(first: 10) { totalCount edges { node {
              id description
              domainCoversFolder(first: 10) { totalCount }
              descriptionAssertions { selected evidence { locator target { kind ... on KindCodeBlob { digest } } } }
            } } }
          }`,
        });
        expect(result.status, JSON.stringify(result.body)).toBe(200);
        expect(result.body).toMatchObject({ data: { allDomain: { totalCount: 1, edges: [{ node: {
          id: expect.any(String), description: PINNED_PHRASE,
          domainCoversFolder: { totalCount: 0 },
          descriptionAssertions: [{ selected: true, evidence: [{ locator: {
            path: sourcePath, lineStart: 2, lineEnd: 2,
          }, target: { kind: 'code.blob', digest: createHash('sha256').update(source).digest('hex') } }] }],
        } }] } } });
      });
    } finally {
      await owner.close();
    }
  }, PINNED_TEXT_CASE_TIMEOUT_MS);

  test('a result past the run cap is kept, and the next unit asks for no prompt', async () => {
    // The cap counts the new tokens of the report — input, output and cache writes. Already admitted facts stand.
    const f = fixture();
    const declarations = readKinds(f.product);
    if (!declarations.present) return;
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: await readPinnedGraphContract(f.product) });
    try {
      const run = await runFill({
        product: f.product, targets: { kinds: ['domain', 'code.module'], requested: ['domain', 'code.module'] },
        tokenCap: 300_000, database: owner,
        prepareContract: async (contract) => { await prepareTestStore(owner, { contract }); },
        home: f.home, steps: ['plugin-turns'], workers: 1,
        unconfined: true,
        pluginAgent: { adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'cap', 'new-heavy'] }, connect: connectRecordingAgent(f.record) },
      });
      expect(run.ok).toBe(true);
      if (!run.ok) return;
      // One agent unit runs first and its result stands; the next finds the cap spent, ends with that reason once, and
      // is not retried (one attempt, where a plain failure spends three).
      const units = run.units.filter((unit) => unit.unitId.startsWith('plugin-turns/agent-fill:'));
      expect(units.map((unit) => unit.state).sort()).toEqual(['failed', 'published']);
      expect(units.find((unit) => unit.state === 'failed')?.attempts).toBe(1);
      expect(run.state).toBe('completed_partial');
      // What the first agent produced stands, with its evidence: the cap took nothing away from it.
      const entities = await executeGraphql(owner, { manifest: declarations.manifest, folder: f.product }, { query: '{ allDomain(first: 10, orderBy: [{field: name}]) { edges { node { name } } } allCodeModule(first: 10, orderBy: [{field: name}]) { edges { node { name } } } }' });
      expect(entities.status).toBe(200);
      const held = (entities.body as { data: { allDomain: { edges: { node: { name: string } }[] }; allCodeModule: { edges: { node: { name: string } }[] } } }).data;
      expect([held.allDomain.edges.map((edge) => edge.node.name), held.allCodeModule.edges.map((edge) => edge.node.name)].filter((names) => names.length > 0)).toEqual([expect.any(Array)]);
      // The run says it went over, and the unit that went over the cap says why it ended.
      const events = await readProgress(owner, run.runId);
      expect(events.some((event) => event.kind === 'unit-progress' && event.summary.includes('went over its bound after producing'))).toBe(true);
      expect(events.find((event) => event.kind === 'run-token-overrun')?.summary).toContain('reported new tokens 1000160');
      const failed = events.find((event) => event.kind === 'unit-failed' && event.unitId === units.find((unit) => unit.state === 'failed')?.unitId);
      expect(failed?.summary).toContain('was stopped by its tokens bound and is not retried');
      expect(failed?.summary).toContain('1,000,160 tokens (input, output and cache writes; cache reads are not counted)');
      // Only one turn asked the model anything: the second unit ended before its prompt.
      const turns = readFileSync(f.record, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { task: { kind: string } });
      expect(turns.map((turn) => turn.task.kind)).toHaveLength(1);
    } finally {
      await owner.close();
    }
  }, 180_000);

  test('a cache-heavy report of a million tokens stops nothing and both units publish', async () => {
    // The profile ALX-3859 was filed for: 1,000,460 tokens reported, 1,000,000 of them cache reads the provider re-sent.
    // The run's cap counts the 460 new tokens, so neither the cap nor either unit's share is crossed.
    const f = fixture();
    const declarations = readKinds(f.product);
    if (!declarations.present) return;
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: await readPinnedGraphContract(f.product) });
    try {
      const run = await runFill({
        product: f.product, targets: { kinds: ['domain', 'code.module'], requested: ['domain', 'code.module'] },
        tokenCap: 300_000, database: owner,
        prepareContract: async (contract) => { await prepareTestStore(owner, { contract }); },
        home: f.home, steps: ['plugin-turns'], workers: 1,
        unconfined: true,
        pluginAgent: { adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'cap', 'cache-heavy'] }, connect: connectRecordingAgent(f.record) },
      });
      expect(run.ok).toBe(true);
      if (!run.ok) return;
      expect(run.state).toBe('succeeded');
      expect(run.units.filter((unit) => unit.unitId.startsWith('plugin-turns/agent-fill:')).map((unit) => unit.state))
        .toEqual(['published', 'published']);
      const events = await readProgress(owner, run.runId);
      expect(events.some((event) => event.kind === 'run-token-overrun' || event.kind === 'run-paused')).toBe(false);
      // The report's tokens are kept whole for the reader: only the bounds count the new ones.
      const rows = await Promise.all(['agent-fill:domain', 'agent-fill:code.module']
        .map(async (unit) => await readAgentUsageRows(owner, run.runId, unit)));
      expect(rows.map((row) => row.length)).toEqual([1, 1]);
      for (const [input, output, cachedWrite, cachedRead, total] of rows.map((row) => [row[0]?.inputTokens, row[0]?.outputTokens,
        row[0]?.cachedWriteTokens, row[0]?.cachedReadTokens, row[0]?.totalTokens])) {
        expect([input, output, cachedWrite, cachedRead, total]).toEqual([300, 150, 10, 1_000_000, 1_000_460]);
      }
    } finally {
      await owner.close();
    }
  }, 180_000);

  test('a report after cancellation pauses before the next agent unit starts', async () => {
    const f = fixture();
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: await readPinnedGraphContract(f.product) });
    try {
      const run = await runFill({
        product: f.product, targets: { kinds: ['domain', 'code.module'], requested: ['domain', 'code.module'] },
        tokenCap: 4, database: owner,
        prepareContract: async (contract) => { await prepareTestStore(owner, { contract }); },
        home: f.home, steps: ['plugin-turns'], workers: 1, unconfined: true,
        pluginAgent: {
          adapter: {
            id: 'fixture-acp', command: process.execPath,
            args: [join(import.meta.dir, 'fixtures/acp-fake-agent/acp-fake-agent.ts'), '--scenario', 'cancel-usage'],
          },
          connect: connectAcpAgent,
        },
      });
      expect(run).toMatchObject({ ok: true, state: 'paused' });
      if (!run.ok) throw new Error(JSON.stringify(run));
      const reason = 'Run new-token overrun: cap 4, estimate at stop 2, reported new tokens 42.';
      expect(await readRunPauseSetting(owner, run.runId)).toMatchObject({ afterTokens: null, reason });
      const events = await readProgress(owner, run.runId);
      expect(events.filter(event => event.kind === 'run-token-overrun')).toEqual([expect.objectContaining({ summary: reason })]);
      const started = new Set(events.filter(event => event.kind === 'unit-started' && event.unitId.startsWith('plugin-turns/agent-fill:')).map(event => event.unitId));
      expect(started.size).toBe(1);
    } finally {
      await owner.close();
    }
  }, 180_000);

  test('submit corrects a refused fact and replays the original acknowledgement on PostgreSQL', async () => {
    // Owner's rule (2026-11-15): a produced result is never discarded, even incomplete — the entries the contract and
    // the graph can take are published, the rest are named with the reason, and the run says the answer was partial.
    const f = fixture(false, FILES, 'README.md');
    const declarations = readKinds(f.product);
    if (!declarations.present) return;
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: await readPinnedGraphContract(f.product) });
    try {
      const run = await runFill({
        product: f.product, targets: { kinds: ['domain'], requested: ['domain'] },
        tokenCap: 200_000, database: owner,
        prepareContract: async (contract) => {
          await prepareTestStore(owner, { contract });
          await owner.transaction('write', async tx => {
            await bindTestWriteCapability(tx, contract);
            await publishGraphDrafts(tx, contract, {
              removals: [],
              vertices: [{
                kind: 'domain', key: { name: 'Existing' }, values: { description: 'An established fact.' },
                producer: 'fixture', producerVersion: '1',
              }],
            });
          });
        },
        home: f.home, steps: ['plugin-turns'], workers: 1,
        unconfined: true,
        pluginAgent: { adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'malformed'] }, connect: connectRecordingAgent(f.record) },
      });
      expect(run.ok).toBe(true);
      if (!run.ok) return;
      expect(run.state, JSON.stringify((await readProgress(owner, run.runId)).filter(event => event.kind === 'unit-failed'))).toBe('succeeded');
      const turns = readFileSync(f.record, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const turn = turns.find(turn => turn.task.kind === 'domain');
      expect(turn.prompt).not.toContain('Reply with exactly one word');
      const { original, correction, losingCorrection, winningDescription, replay, delayed, duplicate, closing, finalized } = turn.submission;
      const correctedId = original.items[2].factId;
      const delayedId = original.items[3].factId;
      expect(typeof correctedId).toBe('string');
      expect(original.items[2]).toMatchObject({ status: 'rejected', path: '/vertices/2' });
      expect(original.items.find((item: { list: string; index: number }) => item.list === 'vertices' && item.index === 6)).toMatchObject({ status: 'rejected', code: 'CONFLICT' });
      expect(original.items.find((item: { list: string; index: number }) => item.list === 'vertices' && item.index === 7)).toMatchObject({ status: 'rejected', code: 'CONFLICT' });
      expect(losingCorrection.items[0]).toMatchObject({ status: 'rejected', code: 'CONFLICT' });
      expect(finalized.error.code).toBe('UNIT_FINALIZED');
      expect(correction.items[0]).toMatchObject({ status: 'accepted', factId: correctedId, uid: expect.any(String) });
      expect(replay).toEqual(original);
      expect(delayed.items[0]).toMatchObject({ factId: delayedId, status: 'accepted' });
      expect(duplicate).toMatchObject({ committed: 0, items: [{ status: 'duplicate', uid: expect.any(String) }] });
      expect(delayed.requestId).not.toBe(duplicate.requestId);
      expect(delayed.items[0].factId).not.toBe(duplicate.items[0].factId);
      const detail = await readFillRunDetail(owner, run.runId, {
        detail: true, now: Date.now(), pluginExecutors: new Map([['agent-fill', 'agent']]),
      });
      const timeline = detail && 'steps' in detail ? detail.steps : [];
      const history = timeline.find(step => step.unitId === 'plugin-turns/agent-fill:domain')?.submissionHistory;
      const versions = history?.filter(item => item.factId === correctedId);
      expect(versions?.map(item => item.status)).toEqual(['rejected', 'accepted']);
      const laterVersions = history?.filter(item => item.factId === delayedId);
      expect(laterVersions?.map(item => item.status)).toEqual(['rejected', 'accepted']);
      expect(laterVersions![1]!.confirmationOrder).toBeGreaterThan(versions![1]!.confirmationOrder);
      expect(versions?.map(item => Object.keys(item).sort())).toEqual(Array.from({ length: 2 }, () =>
        ['confirmationOrder', 'factId', 'generation', 'index', 'list', 'status']));
      expect(closing.end).toBe('partial');
      const domains = await executeGraphql(owner, { manifest: declarations.manifest, folder: f.product }, { query: '{ allDomain(first: 10, orderBy: [{field: name}]) { edges { node { name description domainCoversFolder { totalCount } } } } }' });
      expect(domains.status).toBe(200);
      const domainRows = (domains.body as { data: { allDomain: { edges: { node: { name: string; description: string; domainCoversFolder: { totalCount: number } } }[] } } }).data.allDomain.edges.map((edge) => edge.node);
      expect(domainRows.find(row => row.name === 'Recovered')?.description).toBe(winningDescription);
      expect(domainRows.map((row) => row.name)).toEqual(['Delayed', 'Existing', 'Identity', 'Orders', 'Recovered']);
      expect(domainRows.reduce((count, row) => count + row.domainCoversFolder.totalCount, 0)).toBe(2);
      const unit = run.units.find(row => row.unitId === 'plugin-turns/agent-fill:domain')!;
      const unitUid = await owner.transaction('snapshot', tx => readUnitGraphUidIn(tx, unit.unitId, unit.generation));
      const receipts = await readUnitSubmissionReceipts(owner, unitUid!);
      const answers = receipts.map(row => row.answer as {
        requestId: string; confirmationOrder: number;
        items: { status: string; factId: string; uid?: string }[];
      });
      expect(new Set(answers.map(answer => answer.requestId)).size).toBe(answers.length);
      expect(new Set(answers.map(answer => answer.confirmationOrder)).size).toBe(answers.length);
      const items = answers.flatMap(answer => answer.items);
      expect(items.filter(item => item.status === 'accepted')).toHaveLength(6);
      expect(items).toContainEqual(expect.objectContaining({ status: 'accepted', factId: expect.any(String), uid: expect.any(String) }));
      expect(items).toContainEqual(expect.objectContaining({ status: 'rejected', factId: expect.any(String) }));
    } finally {
      await owner.close();
    }
  }, 180_000);
  test('an explicit empty completion records complete coverage', async () => {
    const f = fixture();
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: await readPinnedGraphContract(f.product) });
    try {
      const run = await runFill({
        product: f.product, targets: { kinds: ['domain'], requested: ['domain'] },
        tokenCap: 200_000, database: owner,
        prepareContract: async contract => { await prepareTestStore(owner, { contract }); },
        home: f.home, steps: ['plugin-turns'], workers: 1, unconfined: true,
        pluginAgent: { adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'none'] }, connect: connectRecordingAgent(f.record) },
      });
      if (!run.ok) throw new Error(JSON.stringify(run));
      const events = await readProgress(owner, run.runId);
      expect(run.state).toBe('succeeded');
      expect(events.some(event => event.kind === 'unit-failed')).toBe(false);
      const declaration = readKinds(f.product);
      if (!declaration.present) throw new Error('Missing fixture manifest.');
      const graph = await executeGraphql(owner, { manifest: declaration.manifest, folder: f.product }, { query: '{ allDomain { totalCount } }' });
      expect(graph.body).toMatchObject({ data: { allDomain: { totalCount: 0 } } });
    } finally { await owner.close(); }
  }, 180_000);

});
