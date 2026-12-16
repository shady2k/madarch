import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { GraphContract } from '../src/graph/contract.js';
import { readKindAssertions } from '../src/graph/records.js';
import { closureOf } from '../src/plugin/closure.js';
import { fixturePrefix, readFolderManifestText, starterManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
import { useRepositoryPlugins } from './enabled-plugins-fixture.js';
import { fillCliPeer } from './fill-cli-peer.js';
import { makeProduct } from './knowledge-fixture.js';

const fields = [
  { name: 'id', type: 'text', meaning: 'The stable summary identity.', example: 'joined', required: true },
  { name: 'title', type: 'text', meaning: 'The statement read from the documents.', example: 'Alpha and Beta', required: true, evidence: true },
];
export const outputs = { vertices: [{ kind: 'probe.summary', key: ['id'], fields }], edges: [] };
const alpha = 'Alpha\n';
export const digest = createHash('sha256').update(alpha).digest('hex');
export const answer = { vertices: [{ kind: 'probe.summary', key: { id: 'joined' }, values: { title: 'Alpha and Beta' }, evidence: { target: { kind: 'code.blob', key: { digest } }, path: 'docs/a.md', lineStart: 1, lineEnd: 1 } }], end: { state: 'complete' } };

export function createProbeSummaryFixture(agent: boolean, peer: string) {
  const root = mkdtempSync(join(tmpdir(), 'madarch-agent-fill-'));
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
  writeFileSync(fake, peer);
  return { root, home, product, repo, closure, fake, manifestText };
}

/** A scripted peer that leaves the fixture output under ACP control. */
export const submissionPeer = (prompt: string, usage?: { inputTokens: number; outputTokens: number }) => `import { createInterface } from 'node:readline';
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

export const MALFORMED = submissionPeer(`
  const malformed = await invoke('submit', '{');
  if (!malformed.failed || malformed.data.items !== undefined) throw new Error('Malformed JSON was accepted.');
  await submitFixtureFacts({ end: { state: 'partial', cause: 'No usable facts in this attempt.' } });
`, { inputTokens: 2, outputTokens: 1 });

export async function readSummaries(owner: DatabaseOwner, contract: GraphContract) {
  return await owner.transaction('snapshot', (tx) => readKindAssertions(tx, 'vertex', 'probe.summary', ['title'], { contract }));
}
