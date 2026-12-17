/**
 * A required `key-edges` role is what the graph writer refuses a vertex without (`REQUIRED_PARENT` in
 * `src/graph/write.ts`). Every kind of the starter catalogue that declares one must therefore reach the agent with its
 * roles, and the fill it plans must hold the parent kind and run it first — the live run of ALX-3124 died because the
 * planner deferred `domain` and the agent had never been told the role existed.
 */
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { starterManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
import { useRepositoryPlugins } from './enabled-plugins-fixture.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { parsePluginManifest } from '../src/plugin/closure.js';
import { fillKindsOf, planFillDeclarations, type FillPluginDeclaration } from '../src/plugin/fill-declarations.js';
import { agentTaskOf } from '../src/fill/plugin-turns.js';

/** The one agent the fill's last resort is: a wildcard producer of every kind's gaps, as `agent-fill` declares it. */
function wildcardAgent(): FillPluginDeclaration {
  const text = JSON.stringify({
    version: '1.0.0', entry: 'main.ts', runtime: { name: 'bun', version: '1.4.5' }, name: 'agent-fill',
    // No reads: a wildcard that reads both a kind and the kind whose key-edge it needs is a cycle of its own
    // (agent-fill:code.blob -> agent-fill:code.file -> agent-fill:code.blob on this catalogue, before this change too).
    produces: [{ kind: '*', fields: '*', coverage: 'gaps' }],
    agent: { prompt: 'prompt.md', roots: ['.'], catalogue: true },
  }, null, 2);
  return { manifest: parsePluginManifest(text, '/product/plugins/agent-fill/plugin.json'), file: '/product/plugins/agent-fill/plugin.json', text };
}

const folder = mkdtempSync(join(tmpdir(), 'madarch-key-edges-'));
const manifest = (() => {
  mkdirSync(join(folder, 'madarch'), { recursive: true });
  writeFolderManifest(folder, starterManifestText());
  useRepositoryPlugins(folder);
  const read = readKinds(folder);
  if (!read.present) throw new Error('the starter catalogue was not read');
  return read.manifest;
})();
process.on('exit', () => rmSync(folder, { recursive: true, force: true }));

const dependants = [...manifest.kinds.values()].filter((kind) => (kind.keyEdges ?? []).length > 0);

test('the starter catalogue declares key-edges on kinds, so this walk has something to prove', () => {
  expect(dependants.map((kind) => kind.name)).toContain('code.directory');
  expect(dependants.map((kind) => kind.name)).toContain('code.file');
  expect(dependants.length).toBeGreaterThan(50);
});

test('every kind with key-edges plans its parent and runs the parent first', () => {
  const kinds = fillKindsOf(manifest);
  const agent = wildcardAgent();
  const problems: string[] = [];
  for (const kind of dependants) {
    const declaration = kinds.find((entry) => entry.name === kind.name)!;
    const plan = planFillDeclarations({ kinds, plugins: [agent], selectedKinds: [kind.name], agentSelected: true });
    for (const parent of declaration.keyParentRoles?.flat() ?? []) {
      const parentKinds = kinds.find((entry) => entry.name === parent);
      if (parentKinds === undefined) { problems.push(`${kind.name}: its required parent ${parent} is not a declared kind`); continue; }
      // A protected engine kind is written by the engine at start and runs no turn of its own (`system.product`).
      if (parentKinds.engineProtected === true) continue;
      if (!plan.selectedKinds.includes(parent)) problems.push(`${kind.name}: its required parent ${parent} is not planned`);
      // A parent that declares fields gets a turn of its own, and that turn stands before the dependant's.
      if (parentKinds.fields.length > 0) {
        const predecessors = plan.unitPredecessors('agent-fill', kind.name).map((unit) => unit.kind);
        if (!predecessors.includes(parent)) problems.push(`${kind.name}: ${parent} does not run before it (predecessors: ${predecessors.join(', ')})`);
      }
    }
  }
  expect(problems.join('\n')).toBe('');
});

test('every kind with key-edges is handed its roles, with the edge, the side and the parent kinds', () => {
  const contract = manifest.plugins?.get('agent-fill')?.contract;
  expect(contract).toBeDefined();
  const edges = [...(manifest.edges?.values() ?? [])].map((edge) => ({ kind: edge.name, from: edge.from, to: edge.to }));
  const problems: string[] = [];
  for (const kind of dependants) {
    const vertex = contract!.vertices.find((held) => held.kind === kind.name);
    if (vertex?.keyEdges === undefined || vertex.keyEdges.length === 0) { problems.push(`${kind.name}: the agent's contract declares no keyEdges`); continue; }
    const outputs = { vertices: [{ ...vertex, key: [...(vertex.key ?? [])], keyEdges: (vertex.keyEdges ?? []).map((held) => ({ ...held })), fields: (vertex.fields ?? []).map((field) => ({ ...field })) }], edges: [] };
    const task = agentTaskOf(kind, outputs, edges);
    const roles = (task['keyEdges'] ?? []) as { role: string; edge: string; side: string; parentKinds?: string[] }[];
    for (const declared of kind.keyEdges ?? []) {
      const role = roles.find((held) => held.role === declared.role);
      if (role === undefined) { problems.push(`${kind.name}: the task names no role ${declared.role}`); continue; }
      if (role.edge !== declared.edge || role.side !== declared.direction) problems.push(`${kind.name}.${declared.role}: the task names ${role.edge}/${role.side}`);
      const edge = manifest.edges?.get(declared.edge);
      const parents = edge === undefined ? [] : declared.direction === 'from' ? edge.to : edge.from;
      if (JSON.stringify(role.parentKinds ?? []) !== JSON.stringify(parents.filter((parent) => parent !== kind.name))) {
        problems.push(`${kind.name}.${declared.role}: the task names parents ${JSON.stringify(role.parentKinds)} instead of ${JSON.stringify(parents)}`);
      }
    }
  }
  expect(problems.join('\n')).toBe('');
});
