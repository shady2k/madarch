/**
 * The agent fill reads the graph through madarch’s CLI (owner's decision, 2026-11-15): the task it is given is
 * the kind it fills and what that kind means, nothing of the graph stands in the prompt, and the agent's tool calls read
 * the folders, the files and their text from the graph. A scripted ACP agent stands in for the model: it speaks the
 * protocol, it calls the session's server, and it answers from what it read.
 *
 * The fixture publishes through the CLI from a confined ACP agent. The test collects its observations after exit.
 */
import { fillCliPeer } from './fill-cli-peer.js';
import { PINNED_PHRASE, runReleasePinnedTextGate } from './fixtures/pinned-text-gate.js';
import { gitBlobIdOf } from '../src/knowledge/product-pinned-source.js';
import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectRecordingAgent } from './confined-agent-record.js';
import { readRunAgentExchanges } from '../src/fill/agent-exchange.js';
import { connectAcpAgent } from '../src/fill/acp.js';
import { runFill } from '../src/fill/run.js';
import { answerPluginGraphQuery, createPluginGraphCache, pluginGraphAnswerer, pluginTurnAuthority, type PluginTurnWiring } from '../src/fill/plugin-turns.js';
import { answerMembership } from '../src/fill/read-record.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { byCodePoint } from '../src/model/order.js';
import { readProgress, readRunPauseSetting, readUnitReads } from '../src/graph/fill-orchestration.js';
import { readPinnedGraphContract } from '../src/product/fill-stages.js';
import { readAgentUsageRows } from '../src/adapters/agent-usage.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { createTestDatabaseOwner, prepareTestStore } from './test-database.js';
import { makeProduct } from './knowledge-fixture.js';
import { parse, stringify } from 'yaml';
import { CATALOG_FILES } from '../src/knowledge/catalog-assets.js';
import { createHash } from 'node:crypto';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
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
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
    await tool('graph_overview', { kinds: [task.kind] });
    const fileOf = (path) => ({ kind: 'code.file', key: { path },
      keyEdges: { 'code.file-repository': { kind: 'code.repository', key: { name: 'app' } } } });
    const first = { path: 'src/orders/create-order.ts' };
    source = await tool('read_text', { target: fileOf(first.path), field: 'source', lineStart: 1, lineEnd: 2 });
    const content = source.data;
    first.id = content.ref.uid;
    const wideRead = await tool('read_text', { target: fileOf('src/identity/login.ts'), field: 'source', lineStart: 1, lineEnd: 120 });
    const second = wideRead.error ? await tool('read_text', { target: fileOf('src/identity/login.ts'), field: 'source', lineStart: 1, lineEnd: 2 }) : wideRead;
    await tool('graph_overview', {});
    await tool('search_entities', { query: 'handbook', limit: 10 });
    await tool('search_entities', { query: 'handbook', mode: 'paths', pathSuffix: '.MD' });
    const areas = [
      { path: 'src/identity', repository: 'app', read: second.data },
      { path: 'src/orders', repository: 'app', read: content },
    ];
    const evidenceOf = (area) => {
      if (area.read.evidenceBase === undefined) throw new Error('The pinned source supplied no citation: ' + JSON.stringify(area.read));
      return { ...area.read.evidenceBase, lineStart: 1, lineEnd: 2 };
    };
    const domains = areas.map((area) => ({
      kind: 'domain',
      key: { name: capitalised(area.path.split('/').pop()) },
      values: { description: 'The area of the product that ' + area.path + ' answers for, read from its files: ' + content.text.split('\\n')[0] },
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
      const optional = await tool('put_entities', { entities: [{
        key: domains[0].key, values: domains[0].values, evidence: domains[0].evidence,
        requiredRelations: [{ kind: 'domain.covers-folder', side: 'from', target: directoryOf(areas[0]) }],
      }] });
      if (optional.error?.items?.[0]?.path !== '/entities/0/requiredRelations/0') {
        throw new Error('An optional relation was not refused in the entity row: ' + JSON.stringify(optional));
      }
      const unpublished = await tool('get_entities', { targets: [{ kind: 'domain', key: domains[0].key }] });
      if (unpublished.error?.code !== 'TARGET_UNAVAILABLE') throw new Error('A rejected entity row reached the graph');
      const fabricated = await tool('put_entities', { entities: [{
        key: domains[0].key, values: domains[0].values, evidence: { ...domains[0].evidence, digest: '0'.repeat(64) },
      }] });
      if (fabricated.error?.items?.[0]?.code !== 'EVIDENCE_INVALID') throw new Error('The altered digest was not refused: ' + JSON.stringify(fabricated));
      const outside = await tool('open_question', { target: { uid: '00000000-0000-4000-8000-000000000001' }, question: 'Is this in scope?' });
      if (outside.error?.code !== 'TARGET_UNAVAILABLE') throw new Error('The hidden target was not refused');
      const context = prompt.split('\\n').find(line => line.startsWith('Product context: '));
      if (!context) throw new Error('The unit has no bound product parent in its prompt');
      const parent = JSON.parse(context.slice('Product context: '.length));
      for (const operation of ['graph.show', 'graph.text']) {
        const help = await runCommand('describe', operation, {});
        if (help.failed) throw new Error('The scoped operation could not be described: ' + operation);
      }
      const shown = await tool('get_entities', { targets: [{ uid: parent.uid }] });
      if (shown.data?.entities[0]?.identity.kind !== parent.kind) throw new Error('The bound product parent could not be read');
      const listing = { mode: 'paths', limit: 2 };
      const firstPage = await tool('search_entities', listing);
      const expectedPaths = (await tool('search_entities', { ...listing, limit: 20 })).data.hits.map(hit => hit.label);
      const written = await tool('put_entities', { entities: domains.map(({ kind, ...row }) => row) });
      if (written.data?.items?.[0]?.status !== 'accepted') throw new Error('The corrected citation was not accepted: ' + JSON.stringify(written));
      const paths = firstPage.data.hits.map(hit => hit.label);
      let cursor = firstPage._meta.nextCursor;
      while (cursor) {
        const next = await tool('search_entities', { ...listing, cursor });
        if (next.error) throw new Error('File listing could not continue after the write: ' + JSON.stringify(next.error));
        paths.push(...next.data.hits.map(hit => hit.label));
        cursor = next._meta.nextCursor;
      }
      if (!firstPage._meta.nextCursor || new Set(paths).size !== paths.length ||
          JSON.stringify(paths) !== JSON.stringify(expectedPaths)) {
        throw new Error('File listing changed across pages: ' + JSON.stringify({ paths, expectedPaths }));
      }
      const targets = await tool('get_entities', { targets: [{ kind: 'domain', key: domains[0].key }], include: ['evidence'] });
      if (!JSON.stringify(targets).includes('src/identity/login.ts')) throw new Error('The admitted citation cannot be read: ' + JSON.stringify(targets));
      // The receipt states the canonical uid of the row it accepted, so the agent names it without a second read.
      const targetUid = written.data.items[0].uid;
      if (typeof targetUid !== 'string') throw new Error('The accepted entity row stated no uid: ' + JSON.stringify(written));
      if (targetUid !== targets.data.entities[0].ref.uid) throw new Error('The receipt uid is not the entity uid: ' + JSON.stringify({ targetUid, targets }));
      const extra = await tool('open_question', { target: { uid: targetUid }, question: 'Confirm this area?', answer: 'unexpected' });
      if (extra.error?.code !== 'INVALID_ARGUMENT') throw new Error('A question accepted an answer');
      const fileQuestion = (await tool('open_question', { target: { uid: first.id }, question: 'Can you confirm the file scope?' })).data;
      if (fileQuestion?.status !== 'opened') throw new Error('The visible file could not be questioned');
      const asked = { target: { uid: targetUid }, question: 'Can you confirm the fact about this entity?' };
      const opened = (await tool('open_question', asked)).data;
      const repeated = (await tool('open_question', { ...asked, question: ' Can  you confirm the fact about this entity? ' })).data;
      if (!opened?.uid || repeated?.uid !== opened.uid || repeated.status !== 'exists') throw new Error('Question replay failed: ' + JSON.stringify(opened));
      const update = (update) => send({ method: 'session/update', params: { sessionId: m.params.sessionId, update } });
      update({ sessionUpdate: 'tool_call', toolCallId: 'unverified', title: '${JOURNAL_MARKER}', status: 'completed' });
      update({ sessionUpdate: 'plan', entries: Array.from({ length: 319 }, () => ({ content: '${JOURNAL_MARKER}', priority: 'medium', status: 'pending' })) });
      journal = { opened, targetUid, cursor: firstPage._meta.nextCursor };
      answer = { vertices: domains, edges, end: { state: 'complete' } };
    }
    if (process.argv[2] === 'journal' && task.kind === 'code.module') {
      const { kind, requiredRelations, ...unlinked } = answer.vertices[0];
      const rejected = await tool('put_entities', { entities: [unlinked] });
      if (rejected.error?.code !== 'NOT_COMMITTED') throw new Error('PostgreSQL allowed a module without required relations: ' + JSON.stringify(rejected));
      const previous = readFileSync('previous-turns.jsonl', 'utf8').trim().split('\\n').map(JSON.parse).find(turn => turn.journal?.cursor);
      const foreign = await tool('search_entities', { mode: 'paths', limit: 2, cursor: previous?.journal.cursor });
      if (foreign.error?.code !== 'CURSOR_INVALID') throw new Error('A cursor from another attempt was accepted');
      const found = await tool('search_entities', { kinds: ['question'], query: 'confirm' });
      journal = { data: { allQuestion: { totalCount: found.data?.total } } };
      if (found.data?.total !== 2) throw new Error('The next agent could not find the question: ' + JSON.stringify(found));
    }
    // The malformed mode: the entries the agent got right stand beside entries no contract can take — an undeclared
    // field, an undeclared kind, evidence at a file the graph does not hold, and an edge of no declared kind (owner's
    // rule, 2026-11-15: a produced result is never discarded, entry by entry).
    if (process.argv[2] === 'malformed' && task.kind === 'domain') {
      answer.vertices.push(
        { kind: 'domain', key: { name: 'Ghost' }, values: { colour: 'red' }, evidence: domains[0].evidence },
        { kind: 'nonsense', key: { name: 'Nothing' }, values: {}, evidence: domains[0].evidence },
        { kind: 'domain', key: { name: 'Absent' }, values: { description: 'read from a file that is not there' }, evidence: { target: { kind: 'code.blob', key: { digest: '0'.repeat(64) } }, path: 'src/absent.ts', lineStart: 1, lineEnd: 1 } },
      );
      answer.edges.push({ kind: 'domain.links-to-nothing', from: { kind: 'domain', key: domains[0].key }, to: { kind: 'domain', key: domains[0].key }, evidence: domains[0].evidence });
    }
  } catch (error) {
    answer = { vertices: [], edges: [], end: { state: 'partial', cause: String(error) } };
  }
  // The facts and the final marker go through the typed tool (ALX-2178, PR 1, sections 3 and 4): the chat text is no
  // channel for either, so a remark beside the work is read by nobody and the facts are acknowledged one batch at a time.
  if (answer.vertices?.length) await tool('put_entities', { entities: answer.vertices.map(({ kind, ...row }) =>
    kind === task.kind ? row : { ...row, kind }) });
  if (answer.edges?.length) await tool('put_relations', { relations: answer.edges });
  const { state, ...end } = answer.end;
  const submitted = await tool('finish_fill', { status: state, ...end });
  appendFileSync(recordPath, JSON.stringify({ prompt, task, tools, calls, answer, submitted, source, journal, clientCapabilities, fileRead }) + '\\n');
  send({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Submitted ' + String(answer.vertices?.length ?? 0) + ' vertices and ' + String(answer.edges?.length ?? 0) + ' edges: ' + JSON.stringify(submitted).slice(0, 200) } } } });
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
function fixture(journal = false, extraFiles: Readonly<Record<string, string>> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-graph-'));
  roots.push(root);
  const repository = join(root, 'app');
  for (const [path, content] of Object.entries({ ...FILES, ...extraFiles })) {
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
  domain.description.en = 'A domain is an area of the business with its own responsibilities and language.';
  writeFileSync(domainPath, stringify(domain));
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
          connect: async (spec, options) => {
            if (existsSync(f.record)) copyFileSync(f.record, join(options.cwd, 'previous-turns.jsonl'));
            return await connectRecordingAgent(f.record)(spec, options);
          },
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
        journal?: { targetUid: string; opened: { uid: string }; data: { allQuestion: { totalCount: number } } };
      });
      const domainTurn = turns.find((turn) => turn.task.kind === 'domain');
      const moduleTurn = turns.find((turn) => turn.task.kind === 'code.module');
      if (domainTurn === undefined || moduleTurn === undefined) throw new Error(`the fill ran no turn for both kinds: ${JSON.stringify(turns.map((turn) => turn.task.kind))}`);
      const calls = domainTurn.calls;
      const overview = calls.filter(call => call.tool === 'graph_overview')[1]!;
      const shortest = calls.find(call => call.tool === 'search_entities' &&
        (call.arguments as { pathSuffix?: string }).pathSuffix === '.MD')!;
      console.info('Fill discovery fixture', {
        promptBytes: Buffer.byteLength(domainTurn.prompt), overview: overview.bytes,
        searches: calls.filter(call => call.tool === 'search_entities').map(call => call.bytes),
        reads: calls.filter(call => call.tool === 'read_text').map(call => ({ bytes: call.bytes, failed: call.isError })),
        calls: calls.length,
      });
      const exchanges = readRunAgentExchanges(join(f.home, 'traces'), 'fixture-graph-agent').units;
      expect({
        compactOverview: overview.bytes <= 8_192,
        finalReadCursor: JSON.parse(calls[2]!.answer)._meta?.nextCursor ?? null,
        pathSearch: JSON.parse(shortest.answer).data?.hits.map((hit: { label: string }) => hit.label),
        clampedRead: JSON.parse(calls[2]!.answer).data?.range,
        opened: exchanges.find(exchange => exchange.unit.endsWith(':domain'))?.opened.map(open => open.path ?? null),
      }).toEqual({
        compactOverview: true, finalReadCursor: null, pathSearch: ['handbook/overview.md', 'handbook/archive/releases.md'],
        clampedRead: { lineStart: 1, lineEnd: 3 }, opened: ['src/orders/create-order.ts', 'src/identity/login.ts'],
      });
      expect(domainTurn.fileRead?.result).toBeUndefined();
      expect(JSON.stringify(domainTurn.fileRead?.error)).toContain('code is read through the session\'s Graph CLI');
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
        expect(turn.tools).toEqual(['graph_overview', 'search_entities', 'get_entities', 'read_text', 'put_entities', 'put_relations', 'open_question', 'report_problem', 'finish_fill']);
        expect(turn.calls.slice(0, 3).map((call) => call.tool)).toEqual(['graph_overview', 'read_text', 'read_text']);
        expect(turn.calls.at(-1)?.tool).toBe('finish_fill');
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
        expect(failedCalls.map(call => call.tool), JSON.stringify(failedCalls)).toEqual(turn === domainTurn ? ['put_entities', 'get_entities', 'put_entities', 'open_question', 'open_question'] : ['put_entities', 'search_entities']);
        // Query.source answered the file's own bytes from the pinned commit, not from a working copy.
        const read = turn.source as { data: { text: string; lines: number; evidenceBase: { digest: string } } };
        expect(read.data.text).toContain('export function');
        expect(read.data.lines).toBeGreaterThan(0);
        expect(turn.answer.end.state).toBe('complete');
      }
      expect(moduleTurn.journal?.data.allQuestion.totalCount).toBe(2);
      expect(JSON.stringify(moduleTurn.journal)).not.toContain(JOURNAL_MARKER);
      const appFolder = join(f.root, 'wiki');
      mkdirSync(appFolder);
      writeFileSync(join(appFolder, 'index.html'), '<!doctype html><title>Fixture wiki</title>');
      const server = await startPreparedServer({ productFolder: f.product, knowledgeRoot, appFolder, port: 0 });
      try {
        const response = await fetch(`${server.url}/graphql`, {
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
      expect(recorded.question[0]?.target).toBe(domainTurn.journal?.targetUid);
      expect(recorded.author).toEqual([{ kind: 'agent' }]);
      expect(recorded.reads.sort((left, right) => byCodePoint(left.path, right.path))).toEqual([
        { path: 'src/identity/login.ts', property: 'blob', uid: expect.any(String) },
        { path: 'src/orders/create-order.ts', property: 'blob', uid: expect.any(String) },
      ]);
      const domainUnit = run.units.find(unit => unit.unitId === 'plugin-turns/agent-fill:domain')!;
      const dependencies = await readUnitReads(owner, domainUnit.unitId, domainUnit.generation);
      const blobRead = dependencies.find(read => JSON.parse(read.query).method === 'valueWithAssertion');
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

  test('graph.search finds pinned source and its citation survives fill through REST, CLI and bwrap', async () => {
    const sourcePath = 'src/orders/settlement.txt';
    const source = `Settlement routine\n${PINNED_PHRASE}\n`;
    const f = fixture(false, { [sourcePath]: source });
    writeFileSync(join(f.repository, sourcePath), 'Uncommitted replacement\n');
    const knowledgeRoot = knowledgeRootOf(f.home);
    const store = productStoreFolder(f.product, knowledgeRoot);
    const owner = await createTestDatabaseOwner({
      store: storeDatabasePath(store),
      graphContract: await readPinnedGraphContract(f.product),
    });
    try {
      await runReleasePinnedTextGate(f, owner, async uid => {
        const declarations = readKinds(f.product);
        if (!declarations.present) throw new Error(`${f.product}:1: The fixture has no graph catalogue.`);
        const result = await executeGraphql(owner, { manifest: declarations.manifest, folder: f.product }, {
          query: `{
            allDomain(first: 10) { edges { node {
              id description
              domainCoversFolder(first: 10) { edges { node { node { ... on KindCodeDirectory { path } } } } }
              descriptionAssertions { selected evidence { locator target { kind ... on KindCodeBlob { digest } } } }
            } } }
          }`,
        });
        expect(result.status, JSON.stringify(result.body)).toBe(200);
        expect(result.body).toMatchObject({ data: { allDomain: { edges: [{ node: {
          id: uid, description: PINNED_PHRASE,
          domainCoversFolder: { edges: [{ node: { node: { path: 'src/orders' } } }] },
          descriptionAssertions: [{ selected: true, evidence: [{ locator: {
            path: sourcePath, lineStart: 2, lineEnd: 2,
          }, target: { kind: 'code.blob', digest: createHash('sha256').update(source).digest('hex') } }] }],
        } }] } } });
      });
    } finally {
      await owner.close();
    }
  }, 300_000);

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

  test('a malformed answer with entries that stand publishes those entries, and the run says it answered partly', async () => {
    // Owner's rule (2026-11-15): a produced result is never discarded, even incomplete — the entries the contract and
    // the graph can take are published, the rest are named with the reason, and the run says the answer was partial.
    const f = fixture();
    const declarations = readKinds(f.product);
    if (!declarations.present) return;
    const owner = await createTestDatabaseOwner({ btreeGist: true, graphContract: await readPinnedGraphContract(f.product) });
    try {
      const run = await runFill({
        product: f.product, targets: { kinds: ['domain'], requested: ['domain'] },
        tokenCap: 200_000, database: owner,
        prepareContract: async (contract) => { await prepareTestStore(owner, { contract }); },
        home: f.home, steps: ['plugin-turns'], workers: 1,
        unconfined: true,
        pluginAgent: { adapter: { id: 'fixture-acp', command: process.execPath, args: [f.fake, 'malformed'] }, connect: connectRecordingAgent(f.record) },
      });
      expect(run.ok).toBe(true);
      if (!run.ok) return;
      expect(run.state).toBe('succeeded');
      // The two entries that stand are published; the three the contract or the graph cannot take are not.
      const domains = await executeGraphql(owner, { manifest: declarations.manifest, folder: f.product }, { query: '{ allDomain(first: 10, orderBy: [{field: name}]) { edges { node { name domainCoversFolder { totalCount } } } } }' });
      expect(domains.status).toBe(200);
      const domainRows = (domains.body as { data: { allDomain: { edges: { node: { name: string; domainCoversFolder: { totalCount: number } } }[] } } }).data.allDomain.edges.map((edge) => edge.node);
      expect(domainRows.map((row) => row.name)).toEqual(['Identity', 'Orders']);
      expect(domainRows.reduce((count, row) => count + row.domainCoversFolder.totalCount, 0)).toBe(2);
      // The run says the answer was partial, and names what was left out and why.
      const events = await readProgress(owner, run.runId);
      const partial = events.find((event) => event.kind === 'unit-progress' && event.summary.includes('answered partly and published what it held'));
      expect(partial?.summary).toContain('published what it held (4)');
      expect(partial?.summary).toContain('declares no field "colour"');
      expect(partial?.summary).toContain('it does not match the protocol for this list');
      expect(partial?.summary).toContain('it is not a citation');
      expect(partial?.summary).toContain('declares no edge kind "domain.links-to-nothing"');
      // The record holds the whole answer the agent gave: five vertices and three edges, of which the two that stand were kept.
      const turns = readFileSync(f.record, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { answer: { vertices: unknown[]; edges: unknown[] } });
      expect([turns[0]?.answer.vertices.length, turns[0]?.answer.edges.length]).toEqual([5, 3]);
    } finally {
      await owner.close();
    }
  }, 180_000);
});
