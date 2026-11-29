import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { parseKinds } from '../src/product/manifest/kinds.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { bindWriteCapability, publishGraphDrafts } from '../src/graph/write.js';
import { createOperationHost, replayDeferredOperation, resolveOperationScope } from '../src/graph/operation-host.js';
import { createOrchestratorSchema, readConfirmedRoots, readOpenDeferred, readSplitParents } from '../src/graph/fill-orchestration.js';
import { newUid } from '../src/graph/uid.js';
import { StageRegistry } from '../src/fill/registry.js';
import { DEFAULT_ORCHESTRATOR_LIMITS, createOrchestrator, driveRun, planRun, startRun, stopHeartbeat, type FillOrchestrator, type UnitOperationOpening, type UnitOperations } from '../src/fill/orchestrator.js';
import { answerPluginGraphQuery, createPluginTurnStage, pluginGraphAnswerer, pluginTurnAuthority, FINALIZE_RETIREMENTS_UNIT, finalizeRetirementsScheduling, type PluginTurnWiring } from '../src/fill/plugin-turns.js';
import { closureOf, parsePluginManifest } from '../src/plugin/closure.js';
import { referencesOf, sdkReference } from '../src/graph/plugin-turns.js';
import { canonicalJsonDigest } from '../src/model/canonical.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { DeferredOperationRef } from '../src/fill/stage.js';
import type { GraphContract } from '../src/graph/contract.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';
/**
 * The shared world of the renamed-pin cases (decision 0027, PR C of ALX-2101): one mini-graph over the REAL plugin turn
 * stage, orchestrator, operation host, file listing and the closed deferred seams, a store of its own, and two tiny
 * fixture plugins written to a temporary folder — one that states a product's tree, and one that states a marker on a
 * directory the first owns.
 *
 * The mini-graph is three levels deep: a repository, a directory under it and a file under the directory, each key edge
 * `restrict` so a parent can only go once its child has. A file's identity is its full key-edge chain, never its path
 * alone, so `src/main.ts` under `repo-old` and under `repo-new` are two entities. A `code.commit` is evidence by its
 * content (`evidence.immutable: true`): a stale one is no retirement candidate at all.
 */
/** The manifest's own encoding: a Map is a list of pairs, so the declaration survives JSON. */
export const encode = (value: unknown): unknown => value instanceof Map
  ? { $map: [...value].map(([key, held]) => [key, encode(held)]) }
  : Array.isArray(value) ? value.map(encode)
  : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, held]) => [key, encode(held)]))
  : value;

const labels = { en: { out: 'holds', in: 'held by' }, ru: { out: 'держит', in: 'принадлежит' } };
const field = (name: string, type = 'text') => ({ name, type });

/**
 * The mini-graph's declarations: a repository, a directory under it and a file under the directory, every key edge
 * `restrict` so a parent can only go once its child has; a marker the second plugin owns on the directory; and a commit
 * whose content is the fact, so it is never a retirement candidate.
 */
export function manifestOf(): KindsManifest {
  const manifest = parseKinds({ root: {
    kinds: {
      'code.repository': { source: 'graph', key: ['name'], fields: [{ ...field('name'), producers: ['tree'] }] },
      'code.directory': {
        source: 'graph', key: ['path'], 'derives-from': ['code.repository'],
        'key-edges': [{ role: 'code.directory-repository', edge: 'code.directory-repository', side: 'from' }],
        fields: [{ ...field('path'), producers: ['tree'] }],
      },
      'code.file': {
        source: 'graph', key: ['path'], 'derives-from': ['code.directory'],
        'key-edges': [
          { role: 'code.file-repository', edge: 'code.file-repository', side: 'from' },
          { role: 'code.file-directory', edge: 'code.file-directory', side: 'from' },
        ],
        fields: [{ ...field('path'), producers: ['tree'] }],
      },
      'code.commit': { source: 'graph', key: ['hash'], 'derives-from': ['code.file'], evidence: { immutable: true }, fields: [{ ...field('hash'), producers: ['tree'] }] },
      'code.marker': {
        source: 'graph', key: ['name'], 'derives-from': ['code.file'],
        'key-edges': [{ role: 'code.marker-directory', edge: 'code.marker-directory', side: 'from' }],
        fields: [{ ...field('name'), producers: ['marker'] }],
      },
    },
    edges: [
      { name: 'code.directory-repository', from: ['code.directory'], to: ['code.repository'], 'on-parent-delete': 'restrict', cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } }, labels },
      { name: 'code.file-repository', from: ['code.file'], to: ['code.repository'], 'on-parent-delete': 'restrict', cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } }, labels },
      { name: 'code.file-directory', from: ['code.file'], to: ['code.directory'], 'on-parent-delete': 'restrict', cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } }, labels },
      { name: 'code.marker-directory', from: ['code.marker'], to: ['code.directory'], 'on-parent-delete': 'restrict', cardinality: { from: { min: 1, max: 1 }, to: { min: 0, max: null } }, labels },
    ],
    'semantic-bindings': {
      file: { kind: 'code.file', fields: { path: 'path' }, edges: { repository: { kind: 'code.file-repository', direction: 'from' } } },
      repository: { kind: 'code.repository', fields: { name: 'name' } },
    },
  }, at: () => 1 }, '/fixture/catalog.yaml', '/fixture');
  if (manifest.findings.length > 0) throw new Error(`the fixture manifest is unsound: ${JSON.stringify(manifest.findings)}`);
  return manifest;
}

/** The tree one fill extracts: the repository it pins, its directories and files, and the commit it stands on. */
export interface Tree { readonly repository: string; readonly directories: readonly string[]; readonly files: readonly string[]; readonly commit?: string; readonly markers: readonly string[]; readonly partial?: boolean }

export const repositoryRef = (name: string) => ({ kind: 'code.repository', key: { name } });
export const directoryRef = (path: string, repository: string) => ({ kind: 'code.directory', key: { path }, keyEdges: { 'code.directory-repository': repositoryRef(repository) } });
export const fileRef = (path: string, directory: string, repository: string) => ({
  kind: 'code.file', key: { path },
  keyEdges: { 'code.file-repository': repositoryRef(repository), 'code.file-directory': directoryRef(directory, repository) },
});

/** The plugin the case runs: its answer is the tree the case wrote beside it, kind by kind. */
export function writePlugins(root: string, specs: string): { tree: string; marker: string } {
  const tree = join(root, 'plugins/tree');
  const marker = join(root, 'plugins/marker');
  mkdirSync(tree, { recursive: true });
  mkdirSync(marker, { recursive: true });
  const treeOutputs = {
    vertices: [
      { kind: 'code.repository', key: ['name'], fields: [{ name: 'name', type: 'text', meaning: 'name', example: 'name', required: true }, { name: 'url', type: 'text', meaning: 'url', example: 'url', required: false }] },
      { kind: 'code.directory', key: ['path'], keyEdges: [{ role: 'code.directory-repository', edge: 'code.directory-repository', direction: 'from', onDelete: 'restrict' }], fields: [{ name: 'path', type: 'text', meaning: 'path', example: 'path', required: true }] },
      { kind: 'code.file', key: ['path'], keyEdges: [
        { role: 'code.file-repository', edge: 'code.file-repository', direction: 'from', onDelete: 'restrict' },
        { role: 'code.file-directory', edge: 'code.file-directory', direction: 'from', onDelete: 'restrict' },
      ], fields: [{ name: 'path', type: 'text', meaning: 'path', example: 'path', required: true }] },
      { kind: 'code.commit', key: ['hash'], fields: [{ name: 'hash', type: 'text', meaning: 'hash', example: 'hash', required: true }], evidence: { immutable: true } },
    ],
    edges: [
      { kind: 'code.directory-repository', from: 'code.directory', to: 'code.repository', cardinality: { from: 'many', to: 'one' }, labels, fields: [] },
      { kind: 'code.file-repository', from: 'code.file', to: 'code.repository', cardinality: { from: 'many', to: 'one' }, labels, fields: [] },
      { kind: 'code.file-directory', from: 'code.file', to: 'code.directory', cardinality: { from: 'many', to: 'one' }, labels, fields: [] },
    ],
  };
  const markerOutputs = {
    vertices: [{ kind: 'code.marker', key: ['name'], keyEdges: [{ role: 'code.marker-directory', edge: 'code.marker-directory', direction: 'from', onDelete: 'restrict' }], fields: [{ name: 'name', type: 'text', meaning: 'name', example: 'name', required: true }] }],
    edges: [{ kind: 'code.marker-directory', from: 'code.marker', to: 'code.directory', cardinality: { from: 'many', to: 'one' }, labels, fields: [] }],
  };
  writeFileSync(join(tree, 'plugin.json'), JSON.stringify({ name: 'tree', version: '1.0.0', entry: 'main.ts', runtime: { name: 'bun', version: Bun.version }, produces: ['code.repository', 'code.directory', 'code.file', 'code.commit'].map((kind) => ({ kind, fields: '*' })) }));
  writeFileSync(join(tree, 'contract.json'), JSON.stringify({ id: 'tree', version: '1.0.0', outputs: treeOutputs, rights: { network: 'none', graph: true, graphReads: ['files', 'value', 'ownFacts'] } }));
  writeFileSync(join(tree, 'main.ts'), `import { definePlugin } from 'madarch-plugin-sdk';
const spec = await Bun.file(${JSON.stringify(join(specs, 'tree.json'))}).json();
const repository = { kind: 'code.repository', key: { name: spec.repository } };
const directory = (path: string) => ({ kind: 'code.directory', key: { path }, keyEdges: { 'code.directory-repository': repository } });
const dirname = (path: string) => { const cut = path.lastIndexOf('/'); return cut < 0 ? '' : path.slice(0, cut); };
const file = (path: string) => ({ kind: 'code.file', key: { path }, keyEdges: { 'code.file-repository': repository, 'code.file-directory': directory(dirname(path)) } });
await definePlugin({ name: 'tree', version: '1.0.0', contract: ${JSON.stringify(treeOutputs)}, async extract(unit) {
  const answer = (vertices: unknown[]) => ({ vertices, edges: [], end: { state: 'complete' } });
  if (unit.kind === 'code.repository') return answer([repository]);
  if (unit.kind === 'code.directory') return answer(spec.directories.map((path: string) => directory(path)));
  if (unit.kind === 'code.file') return answer(spec.files.map((path: string) => file(path)));
  if (unit.kind === 'code.commit') return answer(spec.commit === undefined ? [] : [{ kind: 'code.commit', key: { hash: spec.commit } }]);
  return answer([]);
} });`);
  writeFileSync(join(marker, 'plugin.json'), JSON.stringify({ name: 'marker', version: '1.0.0', entry: 'main.ts', runtime: { name: 'bun', version: Bun.version }, produces: [{ kind: 'code.marker', fields: '*' }] }));
  writeFileSync(join(marker, 'contract.json'), JSON.stringify({ id: 'marker', version: '1.0.0', outputs: markerOutputs, rights: { network: 'none', graph: true, graphReads: ['files', 'value', 'ownFacts'] } }));
  writeFileSync(join(marker, 'main.ts'), `import { definePlugin } from 'madarch-plugin-sdk';
const spec = await Bun.file(${JSON.stringify(join(specs, 'markers.json'))}).json();
const repository = { kind: 'code.repository', key: { name: spec.repository } };
const directory = (path: string) => ({ kind: 'code.directory', key: { path }, keyEdges: { 'code.directory-repository': repository } });
await definePlugin({ name: 'marker', version: '1.0.0', contract: ${JSON.stringify(markerOutputs)}, async extract() {
  return { vertices: spec.names.map((name: string) => ({ kind: 'code.marker', key: { name }, keyEdges: { 'code.marker-directory': directory(spec.directory) } })), edges: [],
    end: spec.partial === true ? { state: 'partial', cause: 'the case stopped the turn short' } : { state: 'complete' } };
} });`);
  return { tree, marker };
}

export interface World {
  readonly owner: DatabaseOwner;
  readonly orchestrator: FillOrchestrator;
  readonly contract: GraphContract;
  readonly wiring: PluginTurnWiring;
  readonly folder: string;
  /** Writes what the next fill extracts: the pinned tree and the markers the second plugin states. */
  readonly pin: (tree: Tree) => void;
  readonly close: () => Promise<void>;
}

const PLUGIN_LOCK = (id: string, folder: string) => ({ id, version: '1.0.0', closure: closureOf(folder).hash, path: `plugins/${id}` });

/** The real store, queue, plugin turn stage and orchestrator: nothing of the fill is a fixture here. */
export async function world(): Promise<World> {
  const folder = mkdtempSync(join(tmpdir(), 'madarch-pin-rename-'));
  const manifest = manifestOf();
  const contract = graphContractOf(manifest);
  const storeContract = withManifestContract(contract);
  const specs = mkdtempSync(join(tmpdir(), 'madarch-pin-specs-'));
  const plugins = writePlugins(folder, specs);
  const owner = await createTestDatabaseOwner({ graphContract: storeContract });
  await createOrchestratorSchema(owner);
  const queue = await createPgBossQueue({ owner, supervise: false });
  await queue.declare({ name: 'fill-units', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false, singletons: true });
  const catalogue = withManifestContract(contract);
  // The store's own declarations: the manifest a file listing reads, and the kind rows a produced kind's applicability cites.
  await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, catalogue);
    await publishGraphDrafts(tx, catalogue, {
      vertices: [
        { kind: 'manifest.catalogue', key: { name: 'product' }, values: { declaration: JSON.stringify(encode(manifest)) }, producer: 'fixture-host', producerVersion: '1' },
        ...contract.vertex.map((kind) => ({ kind: 'manifest.kind', key: { name: kind.name }, values: { declaration: '{}' }, producer: 'fixture-host', producerVersion: '1' })),
      ],
      removals: [],
    });
  });
  const locks = new Map([
    ['tree', PLUGIN_LOCK('tree', plugins.tree)],
    ['marker', PLUGIN_LOCK('marker', plugins.marker)],
  ]);
  const declarations = new Map([
    ['tree', { id: 'tree', declaration: parsePluginManifest(readFileSync(join(plugins.tree, 'plugin.json'), 'utf8'), join(plugins.tree, 'plugin.json')), declarationFile: join(plugins.tree, 'plugin.json'), declarationText: readFileSync(join(plugins.tree, 'plugin.json'), 'utf8'), contract: JSON.parse(readFileSync(join(plugins.tree, 'contract.json'), 'utf8')).outputs, path: 'plugins/tree', line: 1 }],
    ['marker', { id: 'marker', declaration: parsePluginManifest(readFileSync(join(plugins.marker, 'plugin.json'), 'utf8'), join(plugins.marker, 'plugin.json')), declarationFile: join(plugins.marker, 'plugin.json'), declarationText: readFileSync(join(plugins.marker, 'plugin.json'), 'utf8'), contract: JSON.parse(readFileSync(join(plugins.marker, 'contract.json'), 'utf8')).outputs, path: 'plugins/marker', line: 1 }],
  ]);
  let pins: readonly string[] = [];
  const wiring = {
    owner, productFolder: folder, contract: storeContract,
    manifest: { ...manifest, file: join(folder, 'madarch/catalog.yaml'), plugins: declarations },
    locks, snapshots: { pins: async () => [] }, releaseHashes: [...locks.values()].map((lock) => lock.closure), unconfined: true,
    // The run's pinned repositories: what a `graph.files` read is filtered by, and what the next run's pins move.
    pinnedRepositories: pins,
  } as unknown as PluginTurnWiring;
  // The pin set is read when a run plans, so the wiring's own list is a getter over the case's current pins.
  Object.defineProperty(wiring, 'pinnedRepositories', { get: () => pins, enumerable: true });
  const stage = createPluginTurnStage(wiring);
  const authority = (id: string) => pluginTurnAuthority(wiring, id);
  const operations: UnitOperations = {
    async open({ unit, plan, job, queue: claimed }: UnitOperationOpening) {
      const held = authority(plan.stageUnitId);
      const parents = await readSplitParents(owner, unit.unitId, unit.generation);
      const opened = await owner.transaction('write', async (tx) => {
        const { binding } = await startupBinding(tx, storeContract, held?.sourceName ?? unit.stageId, held?.permissions ?? []);
        const parentUids: string[] = [];
        for (const parent of parents) parentUids.push((await resolveOperationScope(tx, storeContract, binding, { runId: unit.runId, unitId: parent.unitId, generation: parent.generation })).unitUid);
        const scope = await resolveOperationScope(tx, storeContract, binding, { runId: unit.runId, unitId: unit.unitId, generation: unit.generation, scope: plan.stageUnitId, parentUids });
        await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
        return { ...scope, capability: binding };
      });
      return { sourceUid: opened.capability.sourceUid, unitUid: opened.unitUid, host: createOperationHost({ owner, queue: claimed, job, contract: storeContract, capability: opened.capability, runUid: opened.runUid, unitUid: opened.unitUid }) };
    },
    async replayDeferredOperation({ unit, plan, job, queue: claimed }: UnitOperationOpening, ref: DeferredOperationRef) {
      if (plan.stageUnitId !== FINALIZE_RETIREMENTS_UNIT) throw new Error(`only the finalizing barrier replays a deferred group; unit "${plan.stageUnitId}" asked for ${ref.unitId}/${ref.operationKey}/${ref.groupKey}`);
      const held = authority(ref.unitId);
      if (held === undefined) throw new Error(`the deferred group "${ref.groupKey}" names "${ref.unitId}", which no declared plugin produces`);
      const roots = finalizeRetirementsScheduling(plan.scope).after;
      return await replayDeferredOperation({ owner, queue: claimed, job, contract: storeContract,
        barrier: { runId: unit.runId, unitId: unit.unitId, generation: unit.generation },
        capability: async (tx) => (await startupBinding(tx, storeContract, held.sourceName, held.permissions, newUid())).binding,
        roots }, ref);
    },
    async openDeferred({ unit, plan }: UnitOperationOpening) {
      if (plan.stageUnitId !== FINALIZE_RETIREMENTS_UNIT) throw new Error(`only the finalizing barrier reads open deferred groups; unit "${plan.stageUnitId}" asked`);
      const roots = await readConfirmedRoots(owner, unit.unitId, unit.generation);
      return await readOpenDeferred(owner, { runId: unit.runId, unitId: unit.unitId, generation: unit.generation, roots });
    },
  };
  const orchestrator = createOrchestrator({
    database: owner, registry: new StageRegistry().register(stage), queue, queueName: 'fill-units', product: 'pin-rename',
    configuration: () => undefined,
    snapshot: () => ({ repository: 'example.invalid/pin-rename', defaultBranch: 'main', commit: 'abc', registryHash: 'registry' }),
    // The plugin's own reads go through the host's answerer: the file listing is what this run pins.
    graph: () => ({ query: async (text: string) => await answerPluginGraphQuery(pluginGraphAnswerer(wiring), text) }),
    // The pinned tree is a unit's named input: a run whose pins moved plans its units again instead of inheriting.
    inputs: () => ({ pin: pins.join(',') }),
    operations,
    limits: { ...DEFAULT_ORCHESTRATOR_LIMITS, retries: 0, maxInFlight: 4 },
  });
  return {
    owner, orchestrator, contract: storeContract, wiring, folder,
    pin(tree: Tree) {
      writeFileSync(join(specs, 'tree.json'), JSON.stringify({ repository: tree.repository, directories: tree.directories, files: tree.files, ...(tree.commit === undefined ? {} : { commit: tree.commit }) }));
      writeFileSync(join(specs, 'markers.json'), JSON.stringify({ repository: tree.repository, directory: tree.directories[0] ?? '', names: tree.markers, ...(tree.partial === true ? { partial: true } : {}) }));
      pins = [tree.repository];
    },
    close: async () => { stopHeartbeat(orchestrator); await queue.stop(); await owner.close(); rmSync(folder, { recursive: true, force: true }); rmSync(specs, { recursive: true, force: true }); },
  };
}

/** One fill: start, plan and drive it to its end. */
export async function fill(world: World, runId: string): Promise<{ readonly state: string; readonly reused: readonly string[]; readonly units: readonly string[] }> {
  expect((await startRun(world.orchestrator, { runId })).ok).toBe(true);
  const planned = await planRun(world.orchestrator, { runId });
  if (planned.outcome !== 'planned') throw new Error(`run ${runId} did not plan: ${JSON.stringify(planned)}`);
  const driven = await driveRun(world.orchestrator, { runId });
  return { state: driven.run.state, reused: planned.reused ?? [], units: planned.units.map((unit) => unit.unitId) };
}

/** Whether the graph still holds an active vertex of this kind under this key value. */
export async function active(world: World, kind: string, fieldName: string, value: string): Promise<boolean> {
  return (await world.owner.run((tx) => tx.query<{ active: boolean }>(`SELECT graph_vertex_active(n.id,$1::text,1) AS active
    FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name=$1 AND n.key->>$2::text=$3::text`, [kind, fieldName, value]))).rows[0]?.active ?? false;
}

/** Every fact the graph holds today, counted per kind: what a repeat fill must leave exactly as it stands. */
export async function currentFacts(world: World): Promise<Record<string, number>> {
  // The product's own kinds alone: a run's bookkeeping (units, progress, operations) is written by every run.
  const rows = (await world.owner.run((tx) => tx.query<{ kind: string; count: string }>(`SELECT k.name AS kind, count(*)::text AS count
    FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name IN ('code.repository','code.directory','code.file','code.commit','code.marker')
    GROUP BY k.name ORDER BY k.name`))).rows;
  return Object.fromEntries(rows.map((row) => [row.kind, Number(row.count)]));
}

/**
 * Every ACTIVE identity of the product's own kinds, by its whole key-edge chain, and every active edge by its ends'
 * identities: what a repeat fill must leave exactly as it stands (ALX-2113). A `node` row alone answers nothing here —
 * a retirement appends a retraction and leaves the identity row in place — so the walk reads the graph's own activity
 * and the identity's own chain, never a count of rows.
 */
export async function activeIdentities(world: World): Promise<{ readonly vertices: readonly string[]; readonly edges: readonly string[] }> {
  const kinds = ['code.repository', 'code.directory', 'code.file', 'code.commit', 'code.marker'];
  return await world.owner.transaction('snapshot', async (tx) => {
    const nodes = (await tx.query<{ id: string; kind: string; active: boolean }>(`SELECT n.id::text AS id,k.name AS kind,graph_vertex_active(n.id,k.name,1) AS active
      FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name=ANY($1::text[])`, [kinds])).rows;
    const identities = new Map<number, string>();
    const vertices: string[] = [];
    for (const kind of kinds) {
      const ids = nodes.filter((node) => node.kind === kind && node.active).map((node) => Number(node.id));
      if (ids.length === 0) continue;
      const references = await referencesOf(tx, world.contract, kind, ids);
      for (const [id, reference] of references) {
        const identity = canonicalJsonDigest(sdkReference(reference));
        identities.set(id, identity);
        vertices.push(identity);
      }
    }
    const edgeKinds = world.contract.edge.map((edge) => edge.name);
    const edges = (await tx.query<{ kind: string; from_node: string; to_node: string }>(`SELECT k.name AS kind,e.from_node::text AS from_node,e.to_node::text AS to_node
      FROM edge e JOIN entity k ON k.id=e.entity_id WHERE k.name=ANY($1::text[]) AND graph_edge_active(e.id,k.name,1)`, [edgeKinds])).rows
      .map((edge) => `${edge.kind} ${identities.get(Number(edge.from_node)) ?? `node:${edge.from_node}`} -> ${identities.get(Number(edge.to_node)) ?? `node:${edge.to_node}`}`);
    return { vertices: vertices.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)), edges: edges.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)) };
  });
}

/** The barrier's unit id in this stage, as the store records it. */
export const BARRIER = `plugin-turns/${FINALIZE_RETIREMENTS_UNIT}`;

/**
 * The tree one fill already holds, stated under the tree plugin's own source: what a product looked like before the pin
 * moved. The next fill's turns meet it as their own facts, and retire it through the reconciliation they read.
 */
export async function seedTree(world: World, tree: Tree): Promise<void> {
  const permissions = [
    ...['code.repository', 'code.directory', 'code.file', 'code.commit'].map((kind) => ({ kind, properties: ['*'], assert: true, retractOwn: true })),
    ...['code.directory-repository', 'code.file-repository', 'code.file-directory'].map((kind) => ({ kind, properties: ['$exists'], assert: true, retractOwn: true })),
  ];
  await world.owner.transaction('write', async (tx) => {
    const { binding } = await startupBinding(tx, world.contract, 'tree', permissions);
    bindWriteCapability(tx, binding);
    const directory = directoryRef(tree.directories[0] ?? '', tree.repository);
    await publishGraphDrafts(tx, world.contract, {
      vertices: [
        { ...repositoryRef(tree.repository), producer: 'tree', producerVersion: '1.0.0' },
        { ...directory, producer: 'tree', producerVersion: '1.0.0' },
        ...tree.files.map((path) => ({ ...fileRef(path, tree.directories[0] ?? '', tree.repository), producer: 'tree', producerVersion: '1.0.0' })),
        ...(tree.commit === undefined ? [] : [{ kind: 'code.commit', key: { hash: tree.commit }, producer: 'tree', producerVersion: '1.0.0' }]),
      ],
      removals: [],
    });
  });
}
