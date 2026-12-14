/**
 * A plugin a starter product installs fills a kind its fields leave to it (ALX-3123).
 *
 * The starter's `doc.term` is a person-authored concept: every field of it binds to the agent, while the glossary plugin
 * extracts terms from a repository's glossary documents, so the two belong to different products. Every bundled plugin's
 * files stand in the starter product, so the glossary's own files do; the fill must then plan no `glossary:doc.term`
 * unit, because the host narrows such a unit to the kind's key alone and the plugin's `definition` would be refused as an
 * undeclared field, and retried on every attempt. These cases hold both sides: the plan of the starter's kind names no
 * such unit, and a claim whose fields resolve to none is no turn of any plugin.
 */
import { describe, expect, onTestFinished, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedStarterSet } from '../src/knowledge/seed.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { BUNDLED_PLUGINS } from '../src/plugin/bundled.js';
import { planFillDeclarations, planManifestFill, type FillPluginDeclaration } from '../src/plugin/fill-declarations.js';

/** A product folder holding one template's starter files, removed when the test ends. */
function seededFolder(template: string): string {
  const folder = mkdtempSync(join(tmpdir(), `madarch-starter-${template}-`));
  seedStarterSet(folder, template);
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** The kinds a bundled plugin's own declaration claims, never the support kinds its contract adds. */
function claimedKinds(id: string): string[] {
  const plugin = BUNDLED_PLUGINS.find((held) => held.id === id);
  if (plugin === undefined) throw new Error(`no bundled plugin ${id}`);
  const held = plugin.files.find((file) => file.path === 'plugin.json')!.content;
  const manifest = JSON.parse(typeof held === 'string' ? held : new TextDecoder().decode(held)) as { produces: { kind: string; edgeOnly?: unknown }[] };
  return manifest.produces.filter((output) => output.kind !== '*' && output.edgeOnly === undefined).map((output) => output.kind);
}

describe('the starter product plans no unit a kind’s fields leave empty', () => {
  test('the everything template plans no glossary turn for its agent-authored doc.term', () => {
    // The starter catalogue's doc.term binds every field to the agent; the glossary plugin is installed beside it, and
    // its blanket claim on the kind resolves to no field at all.
    const folder = seededFolder('everything');
    const read = readKinds(folder);
    if (!read.present) throw new Error('no manifest');
    expect(read.manifest.findings).toEqual([]);
    expect(read.manifest.kinds.get('doc.term')?.fields?.every((field) => field.binding?.kind === 'agent')).toBe(true);
    const plan = planManifestFill(read.manifest, folder, ['doc.term'], true);
    expect(plan.outputs.get('glossary')?.has('doc.term') ?? false).toBe(false);
    expect(plan.order).not.toContain('glossary');
    expect(plan.errors).toEqual([]);
    expect(plan.selectedKinds).not.toContain('domain');
    // The kind is not silently smaller: every field of it is the agent's to fill.
    expect(plan.agentNeeds.find((need) => need.kind === 'doc.term')?.fields).toEqual(
      read.manifest.kinds.get('doc.term')!.fields!.map((field) => field.name),
    );
  }, 60_000);

  test('the extracted-glossary template plans the glossary turn its doc.term binds', () => {
    const folder = seededFolder('extracted-glossary');
    const read = readKinds(folder);
    if (!read.present) throw new Error('no manifest');
    expect(read.manifest.findings).toEqual([]);
    const plan = planManifestFill(read.manifest, folder, ['doc.term'], true);
    expect(plan.outputs.get('glossary')?.has('doc.term') ?? false).toBe(true);
    expect(plan.agentNeeds.find((need) => need.kind === 'doc.term')?.fields ?? []).not.toContain('definition');
  }, 60_000);

  test('every bundled plugin’s claim on a starter kind runs a unit only where a field names it', () => {
    // The general invariant: a plugin claims a kind through its plugin.json, and a kind that declares fields of its own
    // leaves one to the plugin only by naming it (its `producers`, or a binding such as `glossary@1.definition`).
    const folder = seededFolder('everything');
    const read = readKinds(folder);
    if (!read.present) throw new Error('no manifest');
    const plan = planManifestFill(read.manifest, folder, [...read.manifest.kinds.keys()], true);
    for (const plugin of BUNDLED_PLUGINS) {
      const declaration = read.manifest.plugins?.get(plugin.id)?.declaration;
      if (declaration === undefined || declaration.agent !== undefined) continue;
      for (const kind of claimedKinds(plugin.id)) {
        const declared = read.manifest.kinds.get(kind);
        if (declared === undefined || (declared.fields ?? []).length === 0) continue;
        const named = (declared.fields ?? []).some((field) =>
          (field.binding?.kind === 'plugin' && field.binding.plugin === plugin.id) || (field.producers ?? []).includes(plugin.id));
        const planned = plan.outputs.get(plugin.id)?.has(kind) ?? false;
        expect({ plugin: plugin.id, kind, named, planned }).toEqual({ plugin: plugin.id, kind, named, planned: named });
      }
    }
  }, 60_000);
});

describe('the plan runs no unit whose claim resolves to no field', () => {
  /** A deterministic plugin that claims the kind with no field of its own, and the agent of last resort beside it. */
  function plugins(): FillPluginDeclaration[] {
    // The declaration a fill plans is the one `planManifestFill` hands it: the agent's fields are already taken out of a
    // blanket claim (`fields: '*'` on a kind the manifest binds wholly to the agent), so it arrives with no field at all.
    const batch = { name: 'batch', version: '1.0.0', produces: [{ kind: 'doc.term', fields: [] as string[] }] };
    const agent = { name: 'agent-fill', version: '1.0.0', agent: { prompt: 'prompt.md' }, produces: [{ kind: '*', fields: '*', coverage: 'gaps' }] };
    return [
      { manifest: batch as never, file: '/product/plugins/batch/plugin.json' },
      { manifest: agent as never, file: '/product/plugins/agent-fill/plugin.json' },
    ];
  }

  test('a claim whose fields the declaration leaves elsewhere plans no unit for the plugin', () => {
    const plan = planFillDeclarations({
      kinds: [{ name: 'doc.term', fields: ['identifier', 'name', 'definition'], key: ['identifier'], file: '/product/madarch/catalog.yaml', line: 1 }],
      plugins: plugins(),
      selectedKinds: ['doc.term'],
    });
    expect(plan.outputs.get('batch')?.has('doc.term') ?? false).toBe(false);
    // The kind is not silently smaller: the agent fills every field the declaration leaves to it.
    expect(plan.agentNeeds).toEqual([{ kind: 'doc.term', fields: ['identifier', 'name', 'definition'] }]);
    expect(plan.fieldProducers('doc.term').get('definition')).toEqual(['agent-fill']);
  }, 30_000);

  test('a claim on a kind that declares no fields still plans the unit: the contract names them', () => {
    // The other side of the rule: a kind that declares no fields of its own takes the fields its plugin's contract
    // declares, so the plugin has something to fill and its unit stands.
    const plan = planFillDeclarations({
      kinds: [{ name: 'doc.term', fields: [], key: ['name'], file: '/product/madarch/catalog.yaml', line: 1 }],
      plugins: [plugins()[0]!],
      selectedKinds: ['doc.term'],
    });
    expect([...(plan.outputs.get('batch')?.keys() ?? [])]).toEqual(['doc.term']);
  }, 30_000);

  test('the edge-only output of a walled claim goes with it, and names no turn there is not', () => {
    // The glossary's second output publishes doc.term-usage edges beside its doc.term vertices. With the vertex turn
    // walled, the edge turn has no companion to stand on and is dropped too, so the plan never names a unit it lacks.
    const batch = {
      name: 'batch', version: '1.0.0',
      produces: [
        { kind: 'doc.term', fields: [] as string[] },
        { kind: 'code.file', fields: [] as string[], partition: 'key', edgeOnly: { withKind: 'doc.term', pairs: [{ kind: 'doc.term-usage', from: 'doc.term', to: 'code.file', partitionBy: 'to' }] } },
      ],
    };
    const plan = planFillDeclarations({
      kinds: [
        { name: 'doc.term', fields: ['identifier', 'definition'], key: ['identifier'], file: '/product/madarch/catalog.yaml', line: 1 },
        { name: 'code.file', fields: [], key: ['path'], file: '/product/madarch/catalog.yaml', line: 1 },
      ],
      plugins: [{ manifest: batch as never, file: '/product/plugins/batch/plugin.json' }, plugins()[1]!],
      selectedKinds: ['doc.term'],
    });
    expect(plan.order).not.toContain('batch');
    expect(plan.unitPredecessors('batch', 'doc.term')).toEqual([]);
  }, 30_000);
});

describe('a walled claim reads nothing of the fill', () => {
  test('its input is no prerequisite, so an agent-filled kind is not made unavailable by it', () => {
    // A deterministic claim whose fields all belong to the agent plans no turn, and a read of that dead turn is no input
    // of the fill: the kind it names has no producer, and pulling it in would fail the kind the agent fills (ALX-3123).
    const batch = { name: 'batch', version: '1.0.0', produces: [{ kind: 'term', fields: [] as string[], reads: ['lexicon'] }] };
    const agent = { name: 'agent-fill', version: '1.0.0', agent: { prompt: 'prompt.md' }, produces: [{ kind: '*', fields: '*', coverage: 'gaps' }] };
    const plan = planFillDeclarations({
      kinds: [
        { name: 'term', fields: ['name'], key: ['name'], file: '/product/madarch/catalog.yaml', line: 1 },
        { name: 'lexicon', fields: ['title'], key: ['title'], file: '/product/madarch/catalog.yaml', line: 2 },
      ],
      plugins: [{ manifest: batch as never, file: '/product/plugins/batch/plugin.json' }, { manifest: agent as never, file: '/product/plugins/agent-fill/plugin.json' }],
      selectedKinds: ['term'],
    });
    expect(plan.selectedKinds).toEqual(['term']);
    expect(plan.agentNeeds).toEqual([{ kind: 'term', fields: ['name'] }]);
  }, 30_000);

  test('a claim that does name a field still reads its input', () => {
    const batch = { name: 'batch', version: '1.0.0', produces: [{ kind: 'term', fields: ['name'], reads: ['lexicon'] }] };
    const agent = { name: 'agent-fill', version: '1.0.0', agent: { prompt: 'prompt.md' }, produces: [{ kind: '*', fields: '*', coverage: 'gaps' }] };
    const plan = planFillDeclarations({
      kinds: [
        { name: 'term', fields: ['name', 'definition'], key: ['name'], file: '/product/madarch/catalog.yaml', line: 1 },
        { name: 'lexicon', fields: ['title'], key: ['title'], file: '/product/madarch/catalog.yaml', line: 2 },
      ],
      plugins: [{ manifest: batch as never, file: '/product/plugins/batch/plugin.json' }, { manifest: agent as never, file: '/product/plugins/agent-fill/plugin.json' }],
      selectedKinds: ['term'],
    });
    expect(plan.selectedKinds).toEqual(['lexicon', 'term']);
  }, 30_000);
});
