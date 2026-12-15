import { onTestFinished } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { GraphContract } from '../src/graph/contract.js';
import { prepareStore } from '../src/adapters/prepare-store.js';
import { type RunFillOptions } from '../src/fill/run.js';
import { runPublishedFixtureFill as runFill } from './fill-publication-fixture.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { readKindAssertions } from '../src/graph/records.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { closureOf } from '../src/plugin/closure.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { makeProduct } from './knowledge-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';

export const digestOf = (content: string) => createHash('sha256').update(content).digest('hex');

const field = (name: string) => ({ name, type: 'text', meaning: name, example: name, required: true });
type Mode = 'files' | 'multi' | 'unselected-write' | 'undeclared-read' | 'system-git' | 'applicability' | 'profile-applicability' | 'incomplete-partition' | 'partitioned-repository' | 'key-parents' | 'addressed-check';

/** Authored source records are captured into a locked ordinary source plugin, never a native Git stage. */
export function fixture(mode: Mode) {
  const root = mkdtempSync(join(tmpdir(), 'madarch-fill-scenarios-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo'); mkdirSync(repo);
  // The partitioned producer enumerates the pinned tree whole, so its repository holds the pages it reads and nothing else.
  const sourcePath = mode === 'addressed-check' ? 'relay.ts' : 'source.md';
  if (mode === 'addressed-check') {
    copyFileSync(join(import.meta.dir, 'fixtures/observation-relay/repository/relay.ts'), join(repo, sourcePath));
  } else if (mode !== 'partitioned-repository') writeFileSync(join(repo, sourcePath), 'Authored source.\n');
  // A partitioned repository: the producer enumerates one partition per file of the pinned repository, so the partitions
  // of an unchanged repository are the same work on a later fill (madarch-aljjs).
  const files = mode === 'files' ? Array.from({ length: 2603 }, (_, index) => {
    const path = `source-${String(index).padStart(4, '0')}.txt`;
    writeFileSync(join(repo, path), `Authored file ${index}.\n`);
    return { path, content: readFileSync(join(repo, path), 'utf8'), description: `Description of authored file ${index}.` };
  }) : mode === 'partitioned-repository' ? ['one', 'two', 'three'].map((name) => {
    const path = `docs/${name}.md`;
    mkdirSync(join(repo, 'docs'), { recursive: true });
    writeFileSync(join(repo, path), `Authored page ${name}.\n`);
    return { path, content: readFileSync(join(repo, path), 'utf8'), description: `Description of page ${name}.` };
  }) : [{ path: sourcePath, content: readFileSync(join(repo, sourcePath), 'utf8'), description: 'Authored source.' }];
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' });
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'authored sources');
  const firstCommit = git(repo, 'rev-parse', 'HEAD').trim();
  const home = join(root, 'home'); mkdirSync(home);
  const product = makeProduct(home, 'scenarios', repo, 'repo');
  const plugin = join(product, 'plugins/scenarios'); mkdirSync(plugin, { recursive: true });
  const hasAgent = mode === 'applicability' || mode === 'profile-applicability';
  const roles = mode === 'addressed-check' ? [
    { child: 'First', edge: 'first-input', parents: ['Parent'] },
    { child: 'Second', edge: 'second-input', parents: ['Parent'] },
    { child: 'Third', edge: 'third-input', parents: ['Other'] },
  ] : mode === 'key-parents' ? [
    { child: 'Required', edge: 'required-parent', parents: ['Parent', 'Alternative'] },
    { child: 'Required', edge: 'required-anchor', parents: ['Anchor'] },
    { child: 'EmptyChild', edge: 'empty-parent', parents: ['A is missing'] },
    { child: 'FileChild', edge: 'file-parent', parents: ['File'] },
    { child: 'File', edge: 'file-repository', parents: ['Repository'] },
  ] : [];
  const rolesOf = (kind: string) => roles.filter(role => role.child === kind);
  const unproduced = new Set(mode === 'key-parents' ? ['Alternative', 'Anchor', 'File', 'Repository'] : []);
  const entries = mode === 'addressed-check'
    ? [['Parent', [], ['id', 'text']], ['Other', [], ['id', 'text']], ['First', [], ['id', 'text']],
        ['Second', [], ['id', 'text']], ['Third', [], ['id', 'text']], ['Independent', [], ['id', 'text']]] as const
    : mode === 'key-parents'
    ? [
        ['Parent', [], ['id', 'text']], ['Alternative', [], ['id']], ['Anchor', [], ['id']],
        ['Ordering', ['Parent'], ['id', 'text']], ['Required', [], ['id', 'text']],
        ['A is missing', [], ['id', 'text']], ['EmptyChild', [], ['id', 'text']],
        ['Repository', [], ['name']], ['File', [], ['path', 'blob']], ['FileChild', [], ['id', 'text']],
      ] as const
    : mode === 'incomplete-partition'
    ? [['code.file', [], ['path', 'text']], ['Partitioned', ['code.file'], ['id', 'text']]] as const
    : mode === 'partitioned-repository'
    ? [['File', [], ['path', 'text']]] as const
    : mode === 'system-git'
    ? [['X', [], ['id', 'text']], ['Y', [], ['id', 'text']], ['Healthy', [], ['id', 'text']]] as const
    : mode === 'multi' || mode === 'undeclared-read'
    ? [['X', [], ['id', 'text']], ['Y', [], ['id', 'text']], ['A', ['X'], ['id', 'text']], ['B', ['Y'], ['id', 'text']]] as const
    : hasAgent
    ? [['X', [], ['id', 'text']], ['B', [], ['id', 'text']], ['Other', [], ['id', 'text']]] as const
    : [['Files', [], ['path', 'content', 'description']], ['Summary', ['Files'], ['id', 'text']]] as const;
  const contract = { vertices: entries.map(([kind, , fields]) => ({ kind, key: [fields[0]], fields: fields.map(field),
    ...(rolesOf(kind).length === 0 ? {} : { keyEdges: rolesOf(kind).map(role => ({
      role: role.edge, edge: role.edge, direction: 'from', onDelete: 'restrict',
    })) }),
  })), edges: [] };
  const separate = mode === 'system-git' ? 'Healthy' : mode === 'addressed-check' ? 'Independent' : undefined;
  const produces = entries.filter(([kind]) => !unproduced.has(kind) && kind !== separate && (!hasAgent || kind === 'X'))
    .map(([kind, reads]) => kind === 'Partitioned'
      ? { kind, fields: '*', reads: [{ kind: 'code.file', version: 'earlier', producer: 'scenarios' }], partition: 'key' }
      : mode === 'partitioned-repository'
      ? { kind, fields: '*', reads, partition: 'key' }
      : { kind, fields: '*', reads: mode === 'key-parents' ? [] : reads });
  // A plugin that runs a tool is a core plugin and names the one source it owns (decision 0038): this one reads git.
  // The partitioned producer reads the pinned tree itself, as the shipped disk plugin does, so a later pin is a tree it
  // enumerates anew rather than a list this fixture captured when it was written (madarch-aljjs).
  const readsGit = mode === 'system-git' || mode === 'partitioned-repository';
  writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({ name: 'scenarios', version: '1.0.0', entry: 'main.js', runtime: { name: 'bun', version: Bun.version }, produces, ...(readsGit ? { tier: 'core', capabilities: ['git'], tools: [{ name: 'git', source: 'system', minimumVersion: '2.31' }] } : {}) }));
  const roleLabels = { en: { out: 'belongs to', in: 'contains' }, ru: { out: 'принадлежит', in: 'содержит' } };
  const scenarioContract = {
    vertices: contract.vertices.filter(vertex => produces.some(output => output.kind === vertex.kind)),
    edges: roles.filter(role => produces.some(output => output.kind === role.child)).map(role => ({
      kind: role.edge, from: role.child, to: role.parents, cardinality: { from: 'many', to: 'one' }, labels: roleLabels, fields: [],
    })),
  };
  // The partitioned producer reads the pinned tree through the repository input the host mounts for a plugin that declares
  // the filesystem right (decision 0038), as the shipped disk plugin does (madarch-aljjs).
  writeFileSync(join(plugin, 'contract.json'), JSON.stringify({ id: 'scenarios', version: '1.0.0', outputs: scenarioContract, rights: { network: 'none', graph: true, graphReads: ['value', 'ownFacts'], ...(mode === 'partitioned-repository' ? { filesystem: true } : {}) } }));
  writeFileSync(join(plugin, 'main.js'), readFileSync(new URL('./fixtures/plugin-declaration-scenarios/main.js', import.meta.url), 'utf8'));
  writeFileSync(join(plugin, 'scenario.js'), `export const contract=${JSON.stringify(scenarioContract)}; export const mode=${JSON.stringify(mode)}; export const firstCommit=${JSON.stringify(firstCommit)}; export const files=${JSON.stringify(files.map(file => ({ ...file, digest: digestOf(file.content) })))}; export const sourceDigest=${JSON.stringify(digestOf('Authored source.\n'))};\n`);
  const kinds = Object.fromEntries(entries.map(([kind, reads, fields]) => [kind, { source: 'graph', 'derives-from': reads, key: [fields[0]],
    ...(rolesOf(kind).length === 0 ? {} : { 'key-edges': rolesOf(kind).map(role => ({ role: role.edge, edge: role.edge, side: 'from' })) }),
    ...(mode === 'key-parents' && kind === 'File' ? { 'file-text': { repository: 'file-repository', path: 'path', blob: 'blob' } } : {}),
    fields: fields.map(name => ({ name, type: 'text', ...(unproduced.has(kind) ? { producers: ['person'] } : {}) })), ...(hasAgent && kind === 'B' ? { applicability: { dependencies: mode === 'profile-applicability' ? ['X', 'Y'] : ['X'], markers: [] } } : {}) }]));
  const profile = mode === 'profile-applicability' ? {
    Y: { source: 'graph', applicability: { dependencies: [], markers: ['marker.md'] } },
  } : {};
  const plugins = [{ id: 'scenarios', version: 1, path: 'plugins/scenarios', inputs: [...new Set(entries.flatMap(([, reads]) => [...reads]))], outputs: produces.map(({ kind }) => kind), closure: ['plugins/scenarios/plugin.json', 'plugins/scenarios/contract.json', 'plugins/scenarios/main.js', 'plugins/scenarios/scenario.js'] }];
  if (hasAgent) {
    const agent = join(product, 'plugins/probe-agent'); mkdirSync(agent);
    const outputs = { vertices: contract.vertices.filter(vertex => vertex.kind !== 'X'), edges: [] };
    writeFileSync(join(agent, 'plugin.json'), JSON.stringify({ name: 'probe-agent', version: '1.0.0', tier: 'ordinary', capabilities: ['agents'], entry: 'main.js', runtime: { name: 'bun', version: Bun.version }, agent: { prompt: 'prompt.md', roots: ['product'] }, produces: outputs.vertices.map(({ kind }) => ({ kind, fields: '*' })) }));
    writeFileSync(join(agent, 'prompt.md'), 'Fill the fixture kind.');
    writeFileSync(join(agent, 'contract.json'), JSON.stringify({ id: 'probe-agent', version: '1.0.0', outputs, rights: { network: 'none', graph: true, graphReads: ['files', 'value', 'ownFacts'] } }));
    writeFileSync(join(agent, 'main.js'), `import { definePlugin } from 'madarch-plugin-sdk';
await definePlugin({ name: 'probe-agent', version: '1.0.0', contract: ${JSON.stringify(outputs)}, async extract(unit) {
  const evidence = { target: { kind: 'system.content-snapshot', key: { digest: '${digestOf('Authored source.\n')}' } }, path: 'source.md', lineStart: 1, lineEnd: 1 };
  const vertices = unit.kind === 'B' ? [{ kind: 'B', key: { id: 'result' }, values: { text: 'dependent turn ran' }, evidence }] : [];
  return { vertices, end: { state: 'complete' } };
} });`);
    plugins[0]!.outputs = ['X'];
    plugins.push({ id: 'probe-agent', version: 1, path: 'plugins/probe-agent', inputs: [], outputs: ['B', 'Other'], closure: ['plugins/probe-agent/plugin.json', 'plugins/probe-agent/contract.json', 'plugins/probe-agent/main.js', 'plugins/probe-agent/prompt.md'] });
  }
  if (mode === 'system-git') {
    const healthy = join(product, 'plugins/healthy'); mkdirSync(healthy, { recursive: true });
    const outputs = { vertices: contract.vertices.filter(vertex => vertex.kind === 'Healthy'), edges: [] };
    writeFileSync(join(healthy, 'plugin.json'), JSON.stringify({ name: 'healthy', version: '1.0.0', entry: 'main.js', runtime: { name: 'bun', version: Bun.version }, produces: [{ kind: 'Healthy', fields: '*', reads: [] }] }));
    writeFileSync(join(healthy, 'contract.json'), JSON.stringify({ id: 'healthy', version: '1.0.0', outputs, rights: { network: 'none', graph: true, graphReads: ['files', 'value', 'ownFacts'] } }));
    writeFileSync(join(healthy, 'main.js'), `import { definePlugin } from 'madarch-plugin-sdk'; await definePlugin({ name: 'healthy', version: '1.0.0', contract: ${JSON.stringify(outputs)}, async extract() { return { vertices: [{ kind: 'Healthy', key: { id: 'independent' }, values: { text: 'still filled' }, evidence: { target: { kind: 'system.content-snapshot', key: { digest: '${digestOf('Authored source.\n')}' } }, path: 'source.md', lineStart: 1, lineEnd: 1 } }], end: { state: 'complete' } }; } });`);
    plugins[0]!.outputs = ['X', 'Y'];
    plugins.push({ id: 'healthy', version: 1, path: 'plugins/healthy', inputs: [], outputs: ['Healthy'], closure: ['plugins/healthy/plugin.json', 'plugins/healthy/contract.json', 'plugins/healthy/main.js'] });
  }
  if (mode === 'addressed-check') {
    const path = 'plugins/independent';
    const folder = join(product, path);
    mkdirSync(folder);
    const outputs = { vertices: contract.vertices.filter(vertex => vertex.kind === 'Independent'), edges: [] };
    writeFileSync(join(folder, 'plugin.json'), JSON.stringify({
      name: 'independent', version: '1.0.0', entry: 'main.js', runtime: { name: 'bun', version: Bun.version },
      produces: [{ kind: 'Independent', fields: '*', reads: [] }],
    }));
    writeFileSync(join(folder, 'contract.json'), JSON.stringify({
      id: 'independent', version: '1.0.0', outputs, rights: { network: 'none', graph: true, graphReads: ['value', 'ownFacts'] },
    }));
    const evidence = { target: { kind: 'system.content-snapshot', key: { digest: digestOf(files[0]!.content) } }, path: sourcePath, lineStart: 1, lineEnd: 1 };
    writeFileSync(join(folder, 'main.js'), `import { definePlugin } from 'madarch-plugin-sdk';
await definePlugin({ name: 'independent', version: '1.0.0', graph: true, graphReads: ['value', 'ownFacts'], contract: ${JSON.stringify(outputs)}, async extract() {
  await Bun.sleep(2000);
  return { vertices: [{ kind: 'Independent', key: { id: 'result' }, values: { text: 'turn ran' }, evidence: ${JSON.stringify(evidence)} }], end: { state: 'complete' } };
} });`);
    plugins.push({ id: 'independent', version: 1, path, inputs: [], outputs: ['Independent'],
      closure: ['plugin.json', 'contract.json', 'main.js'].map(file => `${path}/${file}`) });
  }
  if (mode === 'files') plugins.push({ id: 'agent-fill', version: 1, path: 'plugins/agent-fill', inputs: [], outputs: [], closure: ['plugins/agent-fill/plugin.json', 'plugins/agent-fill/contract.json', 'plugins/agent-fill/main.ts', 'plugins/agent-fill/prompt.md'] });
  const edges = roles.map(role => ({
    name: role.edge, from: [role.child], to: role.parents, 'on-parent-delete': 'restrict',
    cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } },
    labels: roleLabels,
  }));
  writeFolderManifest(product, stringify({ language: 'en', kinds: { ...kinds, ...profile }, plugins, ...(edges.length === 0 ? {} : { edges }) }));
  const releases = plugins.map(({ id, path }) => ({ id, path, version: '1.0.0', closure: closureOf(join(product, path)).hash }));
  writeFileSync(join(product, 'madarch/plugins.lock'), stringify({ plugins: releases }));
  git(product, 'add', '-A'); git(product, '-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', 'commit', '-qm', mode);
  const advance = (path = 'marker.md', content = 'A later pinned source.\n') => {
    appendFileSync(join(repo, path), content);
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'add marker');
  };
  return { product, home, repo, files, advance, releaseHashes: releases.map(entry => entry.closure) };
}

/** The authored bytes as fixture input, not as extra plugin-produced outputs: the immutable snapshot a fact's evidence names. */
export async function publishSnapshot(owner: DatabaseOwner, contract: GraphContract, contents: readonly string[]): Promise<void> {
  await owner.transaction('write', async tx => {
    const installed = await startupBinding(tx, contract, 'scenario-input');
    await publishGraphDrafts(tx, installed.contract, { vertices: contents.map(content => ({
      kind: 'system.content-snapshot', key: { digest: digestOf(content) }, values: { content },
      producer: 'scenario-input', producerVersion: '1',
    })), removals: [] });
  });
}

export async function open(f: ReturnType<typeof fixture>) {
  const owner = await createTestDatabaseOwner({ btreeGist: true });
  const contract = await readPinnedGraphContract(f.product);
  await prepareStore(owner, { contract });
  await publishSnapshot(owner, contract, [...new Set([...f.files.map(file => file.content), 'Authored source.\n'])]);
  const run = async (target: string | readonly string[], runId: string, options: Pick<RunFillOptions, 'limits' | 'sink' | 'pluginAgent' | 'paths'> = {}) => await runFill({ product: f.product, database: owner, home: f.home, releaseHashes: f.releaseHashes,
    steps: ['plugin-turns'], targets: { kinds: typeof target === 'string' ? [target] : target }, runId,
    ...options,
    prepareContract: async contract => { await prepareStore(owner, { contract }); } });
  const rows = async (kind: string) => await owner.transaction('snapshot', async tx => {
    const declaration = contract.vertex.find(vertex => vertex.name === kind)!;
    return (await readKindAssertions(tx, 'vertex', kind, declaration.fields.filter(field => !declaration.key.includes(field.name)).map(field => field.name), { contract }))
      .map((record): Record<string, unknown> & { assertions: typeof record.selectedAssertions } => ({ ...record.key, ...record.values, assertions: record.selectedAssertions }));
  });
  return { owner, run, rows, contract };
}
