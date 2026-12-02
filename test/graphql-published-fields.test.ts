/**
 * A field the published schema shows has its value table (madarch-q3ak.2): the GraphQL schema, a page's details, its
 * filters and its projections read a kind's fields from the published manifest, while the store prepares one value
 * table per field the graph contract declares. The two declarations are one, so a product that takes a plugin's kind
 * cannot publish a field whose table was never prepared — `doc.term`'s `code`, which the glossary plugin's contract
 * declares and the catalogue's term does not bind, was exactly that field, and reading a term's details failed with
 * `relation "a_…" does not exist`.
 */
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readKinds } from '../src/product/manifest/kinds.js';
import { publishValidatedManifests, startupBinding, validateProductManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { sha256Hex } from '../src/graph/digest.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { assertionValueTableName } from '../src/graph/contract.js';
import { publishedManifestOf } from '../src/graphql/manifest.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { putEntityAssertion } from '../src/graph/graph-writes.js';
import { agentBinding } from '../src/graph/system-installation.js';
import { activateGraphProducer } from '../src/graph/producer-binding.js';
import { reconcileDisputes } from '../src/graph/disputes.js';
import { createTestDatabaseOwner } from './test-database.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

/**
 * The term the catalogue declares and the plugin that fills it: the glossary plugin's contract declares `code` for
 * `doc.term`, and the manifest binds the kind's identity and prose to the agent, exactly as the starter catalogue's
 * term does beside the bundled plugin.
 */
const CONTRACT = {
  id: 'glossary', version: '1.0.0',
  outputs: {
    vertices: [{
      kind: 'doc.term', key: ['name'],
      fields: [
        { name: 'name', type: 'text', meaning: 'The term itself.', example: 'Fill', required: true },
        { name: 'definition', type: 'text', meaning: 'What the term means.', example: 'The one run that reads a product.', required: false },
        { name: 'synonyms', type: 'json', meaning: 'The other names of the term.', example: ['run'], required: false, schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', items: { type: 'string' } } },
        { name: 'code', type: 'json', meaning: 'The names the code uses for the thing.', example: ['fillRun'], required: false, schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', items: { type: 'string' } } },
      ],
    }],
    edges: [],
  },
  rights: { network: 'none', graph: true, graphReads: ['ownFacts'] },
};

const DECLARATION = {
  name: 'glossary', version: '1.0.0', entry: 'main.ts', tier: 'ordinary',
  runtime: { name: 'bun', version: '1.4.2' },
  description: 'A fixture glossary.',
  produces: [{ kind: 'doc.term', fields: '*' }],
};

/** A product holding one kind and the plugin that fills it, committed as a product repository. */
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'madarch-published-fields-'));
  roots.push(root);
  const folder = join(root, 'product');
  for (const path of ['madarch', 'templates', 'plugins/glossary']) mkdirSync(join(folder, path), { recursive: true });
  writeFileSync(join(folder, 'templates', 'entity.liquid'), '');
  writeFolderManifest(folder, `kinds:
  doc.term:
    source: graph
    origin: person
    title: name
    fields:
      - { name: identifier, type: text, binding: { agent: The term's stable identifier. } }
      - { name: name, type: text, binding: { agent: The term's preferred label. } }
      - { name: definition, type: text, binding: { agent: What the term means. } }
    key: [identifier]
plugins:
  - { id: glossary, version: 1, path: plugins/glossary, inputs: [], outputs: [doc.term], closure: [plugins/glossary/contract.json, plugins/glossary/plugin.json] }
`);
  writeFileSync(join(folder, 'plugins', 'glossary', 'contract.json'), JSON.stringify(CONTRACT));
  writeFileSync(join(folder, 'plugins', 'glossary', 'plugin.json'), JSON.stringify(DECLARATION));
  writeFileSync(join(folder, 'madarch', 'plugins.lock'), `plugins:\n  - { id: glossary, version: 1.0.0, closure: ${'a'.repeat(64)}, path: plugins/glossary }\n`);
  const initialized = Bun.spawnSync(['git', '-C', folder, 'init', '-q']);
  if (initialized.exitCode !== 0) throw new Error(initialized.stderr.toString());
  const committed = Bun.spawnSync(['git', '-C', folder, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--allow-empty', '-q', '-m', 'fixture product']);
  if (committed.exitCode !== 0) throw new Error(committed.stderr.toString());
  return folder;
}

test('every field and attribute the published schema shows has its assertion value table', async () => {
  const folder = fixture();
  const read = readKinds(folder);
  if (!read.present) throw new Error('the fixture product declares no manifest');
  expect(read.manifest.findings).toEqual([]);
  const manifest = read.manifest;
  const contract = withAssertionContract(withManifestContract(graphContractOf(manifest)));
  const published = publishedManifestOf(manifest);
  // The plugin's `code` is a field a page can show, so the contract the store prepares must declare it too.
  expect(published.kinds.find((kind) => kind.name === 'doc.term')?.fields.map((field) => field.name)).toContain('code');
  expect(contract.vertex.find((kind) => kind.name === 'doc.term')?.fields.map((field) => field.name)).toContain('code');
  const owner = await createTestDatabaseOwner({ graphContract: withManifestContract(graphContractOf(manifest)) });
  try {
    const tables = new Set((await owner.transaction('snapshot', async (tx) => await tx.query<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name LIKE 'a\\_%'",
    ))).rows.map((row) => row.name));
    const missing = [
      ...published.kinds.flatMap((kind) => kind.fields.map((field) => [kind.name, 'vertex', field.name] as const)),
      ...published.edges.flatMap((edge) => edge.fields.map((field) => [edge.name, 'edge', field.name] as const)),
    ].map(([name, sort, property]) => ({ name, sort, property, table: assertionValueTableName(name, sort, property) }))
      .filter((held) => !tables.has(held.table))
      .map((held) => `${held.sort} ${held.name}.${held.property} (${held.table})`);
    expect(missing).toEqual([]);
  } finally {
    await owner.close();
  }
}, 60_000);

test('a person-authored doc.term reads its details back, authorship and all', async () => {
  const folder = fixture();
  const read = readKinds(folder);
  if (!read.present) throw new Error('the fixture product declares no manifest');
  const manifest = read.manifest;
  const declared = withManifestContract(graphContractOf(manifest));
  const contract = withAssertionContract(declared);
  const owner = await createTestDatabaseOwner({ graphContract: declared });
  try {
    const validation = validateProductManifests(folder);
    if (!validation.ok || validation.value === undefined) throw new Error(JSON.stringify(validation.ok ? 'no manifest' : validation.findings));
    await publishValidatedManifests(owner, validation.value);
    // The conversation the write rests on: evidence is a graph target, never a hidden string.
    const content = 'The acceptance check wrote this term.\n';
    const digest = sha256Hex(Buffer.from(content, 'utf8'));
    await owner.transaction('write', async (tx) => {
      const installed = await startupBinding(tx, declared, 'fixture-evidence');
      await publishGraphDrafts(tx, installed.contract, { vertices: [{ kind: 'system.content-snapshot', key: { digest }, values: { content }, producer: 'fixture', producerVersion: '1' }], removals: [], edges: [] });
    });
    // The MCP host's own write: the agent is the source, the configured person its author.
    const agent = await agentBinding(owner, declared, 'mcp-session', 'Fixture Editor');
    const written = await owner.transaction('write', async (tx) => {
      await activateGraphProducer(tx, contract, agent);
      const answer = await putEntityAssertion(tx, { producer: 'agent:mcp-client', version: 'mcp-session', operationId: 'put-o5-verify-term' }, {
        kind: 'doc.term', key: { identifier: 'o5-verify-term' },
        values: { name: 'Verification term', definition: 'The term the acceptance check writes.' },
        evidence: [{ target: { kind: 'system.content-snapshot', key: { digest } }, locator: { path: 'acceptance.txt', lineStart: 1, lineEnd: 1 } }],
      });
      await reconcileDisputes(tx, contract);
      return answer;
    });
    expect(written.uid).toBeDefined();

    const answer = await executeGraphql(owner, { manifest, folder }, {
      query: '{ entityByKey(kind: "doc.term", key: { identifier: "o5-verify-term" }) { id kind label details { name key value assertions { property value source { kind label } author { kind label } } } } allDocTerm(first: 2) { edges { node { id details { name value } } } } }',
    });
    expect(answer.status).toBe(200);
    const body = answer.body as {
      errors?: { message: string }[];
      data?: {
        entityByKey: { id: string; kind: string; details: { name: string; value: unknown; assertions: { property: string; source: { kind: string; label: string }; author: { kind: string; label: string } }[] }[] } | null;
        allDocTerm: { edges: { node: { id: string; details: { name: string; value: unknown }[] } }[] };
      };
    };
    expect(body.errors).toBeUndefined();
    const term = body.data?.entityByKey;
    expect(term?.kind).toBe('doc.term');
    const details = term?.details ?? [];
    expect(details.map((detail) => detail.name).sort()).toEqual(['code', 'definition', 'identifier', 'name', 'synonyms']);
    expect(details.find((detail) => detail.name === 'identifier')?.value).toBe('o5-verify-term');
    expect(details.find((detail) => detail.name === 'definition')?.value).toBe('The term the acceptance check writes.');
    // The reader sees who stated the value: the writing agent as the source, the configured person as its author.
    const stated = details.find((detail) => detail.name === 'definition')?.assertions ?? [];
    expect(stated).toHaveLength(1);
    expect(stated[0]?.source.kind).toBe('agent');
    expect(stated[0]?.author.kind).toBe('person');
    expect(stated[0]?.author.label).toBe('Fixture Editor');
    // The kind's own list reads the same details, with no missing relation behind it.
    expect(body.data?.allDocTerm.edges.map((edge) => edge.node.id)).toContain(term?.id);
  } finally {
    await owner.close();
  }
}, 60_000);
