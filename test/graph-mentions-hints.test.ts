/**
 * Decision 0039 items 5, 29 and 31: a write's hint suggestions read the same authored fields its mention scan reads
 * (madarch-47vw.9). An immutable evidence payload that states a literal answer suggests nothing, while the authored
 * field beside it keeps its hint, and the content the write stored is the payload its digest keys, byte for byte.
 *
 * The required shards check write hints and the GraphQL projection of stored mentions on a small product fixture.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { sha256Hex } from '../src/graph/digest.js';
import type { GraphContract } from '../src/graph/contract.js';
import type { OuterTransaction } from '../src/history-types.js';
import { putEntityAssertion, writeContractOf } from '../src/graph/graph-writes.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { readKindAssertions } from '../src/graph/records.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { CATALOG_FILES } from '../src/knowledge/catalog-assets.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { agentSource, callProductTool } from './product-command-fixture.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';

const MANIFEST = `kinds:
  doc.term:
    source: graph
    origin: person
    title: title
    fields:
      - { name: title, type: text, producers: [person] }
    key: []
  demo.snapshot:
    source: graph
    origin: person
    title: title
    evidence: { immutable: true, digestField: digest, contentField: content, digestAlgorithm: sha256 }
    fields:
      - { name: title, type: text, producers: [person] }
      - { name: digest, type: text, producers: [person] }
      - { name: content, type: text, producers: [person] }
      - { name: note, type: text, nullable: true, producers: [person] }
    key: [digest]
`;

/** The conversation snapshot the fixture writes cite. */
const CONVERSATION = 'The fixture conversation and source bytes.\nSecond source line.\nThird source line.';

let root = '';
let folder = '';
let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;
let contract: GraphContract;
const agent = { producer: 'agent:codex', version: 'session-1' };

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-mention-hints-'));
  folder = join(root, 'product');
  mkdirSync(join(folder, 'madarch'), { recursive: true });
  const fixture = parse(MANIFEST);
  const catalogue = parse(CATALOG_FILES['catalog.yaml']!);
  fixture.edges = catalogue.edges.filter((edge: { name: string }) => edge.name === 'mentions');
  for (const path of ['rd/decision/doc.decision.yaml', 'strategy/product/domain.yaml']) {
    const { source, origin, title, key, fields } = parse(CATALOG_FILES[path]!);
    const name = path.split('/').at(-1)!.slice(0, -5);
    fixture.kinds[name] = {
      source, origin, title, key,
      fields: fields.filter((field: { type: string }) => field.type !== 'value-set-value'),
    };
  }
  writeFolderManifest(folder, stringify(fixture));
  execFileSync('git', ['init', '-q'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  execFileSync('git', ['add', '-A'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  const read = validateProductManifests(folder);
  if (!read.ok || read.value === undefined) throw new Error(read.ok ? `${folder}:1: the fixture product holds no manifest` : read.findings.map(one => `${one.file}:${String(one.line)}: ${one.message}`).join('\n'));
  contract = writeContractOf(read.value.manifest);
  owner = await createTestDatabaseOwner({ graphContract: contract });
  await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'system.content-snapshot', key: { digest: sha256Hex(Buffer.from(CONVERSATION)) }, values: { content: CONVERSATION }, producer: 'fixture', producerVersion: '1' }], removals: [] });
  });
  await publishValidatedManifests(owner, read.value);
}, 120_000);

afterAll(async () => {
  await owner?.close();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

/** One write of the agent's own, in a transaction of its own: the writer's answer is the response under test. */
async function writeAs<T>(work: (tx: OuterTransaction) => Promise<T>): Promise<T> {
  return await owner.transaction('write', async tx => {
    await bindTestWriteCapability(tx, contract);
    return await work(tx);
  });
}

describe('the write response suggests only authored prose', () => {
  test('an excluded literal beside an authored mention keeps the authored hint and the exact content bytes', async () => {
    const evidence = [{ target: { kind: 'system.content-snapshot', key: { digest: sha256Hex(Buffer.from(CONVERSATION)) } }, locator: { path: 'conversation.txt' } }];
    const neighbour = await writeAs(tx => putEntityAssertion(tx, agent, { kind: 'doc.term', values: { title: 'Hint neighbour' }, evidence }));
    if (neighbour.uid === undefined) throw new Error(`${import.meta.path}:96: written fixture entity has no uid`);
    // The snapshot's content is the payload whose digest keys it, and it names the neighbour in plain words too: a hint
    // built before the exclusion would answer with that occurrence, and a scan that reads it could refuse the write.
    const content = 'A literal [[uid:<lowercase hyphenated UUID>]] example, and the Hint neighbour again.';
    const answer = await writeAs(tx => putEntityAssertion(tx, agent, {
      kind: 'demo.snapshot', key: { digest: sha256Hex(Buffer.from(content)) }, values: { title: 'A literal example', content, note: 'the Hint neighbour stated here' }, evidence,
    }));
    // The authored field keeps its hint, and the excluded content field offers none: only authored prose suggests names.
    expect(answer.hints?.filter(hint => hint.path === '/content')).toEqual([]);
    const authored = answer.hints?.filter(hint => hint.path === '/note') ?? [];
    expect(authored).toHaveLength(1);
    expect(authored[0]!.candidates.map(candidate => candidate.uid)).toEqual([neighbour.uid]);
    // The content the write stored is the payload the digest keys, byte for byte.
    const snapshot = await owner.run(tx => readKindAssertions(tx, 'vertex', 'demo.snapshot', ['content'], { contract }));
    expect(snapshot.map(record => record.values['content'])).toEqual([content]);
  }, 120_000);
});

type Links<T> = { totalCount: number; edges: { node: T }[] };
type EntityId = { id: string };
type Backlinks = Links<{ relation: string; from: EntityId }>;
type DecisionMentions = {
  from: {
    outgoing: Links<{ relation: string; to: EntityId }>;
    mentions: Links<{ discriminator: string; node: EntityId }> & { pageInfo: { hasNextPage: boolean; endCursor: string | null } };
  };
  decision: { backlinks: Backlinks; mentionsOf: Links<{ node: EntityId }> };
  domain: { backlinks: Backlinks };
};

test('MCP decision prose gives title hints and keeps only active UID mentions in both GraphQL directions', async () => {
  const product = new KnowledgeProduct({ productFolder: folder, storeRoot: folder });
  Object.defineProperty(product, 'open', { value: async () => owner });
  const binding = await product.provisionAgentBinding('decision-mentions');
  const source = agentSource('decision-editor', 'decision-mentions');
  const evidence = [{ target: { kind: 'system.content-snapshot', key: { digest: sha256Hex(Buffer.from(CONVERSATION)) } }, locator: { path: 'conversation.txt' } }];
  let operation = 0;
  const put = async (kind: string, key: Record<string, string>, values: Record<string, string>) => {
    const result = await callProductTool(product, { ...source, operationId: `decision-mentions-${++operation}` }, 'put_entity', { kind, key, values, evidence }, binding);
    expect(result.isError, JSON.stringify(result.answer)).toBe(false);
    return result.answer as { uid: string; hints: unknown[] };
  };
  const amber = await put('doc.decision', { identifier: 'ADR-1' }, { title: 'Amber Circuit' });
  const cobalt = await put('domain', { name: 'Cobalt Orchard' }, { description: 'A product area.' });
  const key = { identifier: 'ADR-2' };
  const decision = await put('doc.decision', key, {
    title: 'Routing decision', context: `[[uid:${amber.uid}]] before [[uid:${cobalt.uid}]] and [[uid:${amber.uid}]].`,
  });
  const query = `query ($from: ID!, $decision: ID!, $domain: ID!, $after: String, $recordedAt: DateTime) {
    from: entity(id: $from, recordedAt: $recordedAt) {
      outgoing { totalCount edges { node { relation to { id } } } }
      ... on KindDocDecision {
        mentions(first: 2, after: $after) {
          totalCount pageInfo { hasNextPage endCursor }
          edges { node { discriminator node { id } } }
        }
      }
    }
    decision: entity(id: $decision, recordedAt: $recordedAt) {
      backlinks { totalCount edges { node { relation from { id } } } }
      ... on KindDocDecision { mentionsOf { totalCount edges { node { node { id } } } } }
    }
    domain: entity(id: $domain, recordedAt: $recordedAt) { backlinks { totalCount edges { node { relation from { id } } } } }
  }`;
  const ids = { from: decision.uid, decision: amber.uid, domain: cobalt.uid };
  const graphql = async (options: { after?: string | null; recordedAt?: string } = {}): Promise<DecisionMentions> => {
    const { body, status } = await executeGraphql(owner, { folder }, { query, variables: { ...ids, ...options } });
    if (body.errors !== undefined) throw new Error(`${import.meta.path}: ${folder}: HTTP ${status}: ${body.errors.map(error => error.message).join('; ')}`);
    expect(status, folder).toBe(200);
    return body.data as DecisionMentions;
  };
  const initial = await graphql();
  const linkFrom = { node: { relation: 'mentionsOf', from: { id: decision.uid } } };
  expect(initial.from.outgoing.totalCount).toBe(3);
  expect(initial.from.outgoing.edges.map(({ node }) => [node.relation, node.to.id]).sort()).toEqual(
    [amber.uid, amber.uid, cobalt.uid].map(id => ['mentions', id]).sort(),
  );
  expect(initial.decision.backlinks).toEqual({ totalCount: 2, edges: [linkFrom, linkFrom] });
  expect(initial.domain.backlinks).toEqual({ totalCount: 1, edges: [linkFrom] });
  expect(initial.decision.mentionsOf).toEqual({
    totalCount: 2, edges: Array.from({ length: 2 }, () => ({ node: { node: { id: decision.uid } } })),
  });
  expect(initial.from.mentions.totalCount).toBe(3);
  expect(initial.from.mentions.pageInfo.hasNextPage).toBe(true);
  const second = await graphql({ after: initial.from.mentions.pageInfo.endCursor });
  expect(second.from.mentions).toMatchObject({ totalCount: 3, pageInfo: { hasNextPage: false } });
  const occurrences = [...initial.from.mentions.edges, ...second.from.mentions.edges]
    .map(({ node }) => ({ uid: node.node.id, ...JSON.parse(node.discriminator) as { path: string; start: number; end: number } }))
    .sort((a, b) => a.start - b.start);
  expect(occurrences).toEqual([
    { uid: amber.uid, path: '/values/context', start: 0, end: 44 },
    { uid: cobalt.uid, path: '/values/context', start: 52, end: 96 },
    { uid: amber.uid, path: '/values/context', start: 101, end: 145 },
  ]);

  const recordedAt = await owner.transaction('snapshot', async tx =>
    (await tx.query<{ time: string }>(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS time`)).rows[0]!.time);
  const updated = await put('doc.decision', key, { context: 'See Amber Circuit and Cobalt Orchard.' });
  expect(updated.hints).toEqual([
    { path: '/context', start: 4, end: 17, candidates: [{ uid: amber.uid, kind: 'doc.decision', label: 'Amber Circuit', domain: '' }] },
    { path: '/context', start: 22, end: 36, candidates: [{ uid: cobalt.uid, kind: 'domain', label: 'Cobalt Orchard', domain: '' }] },
  ]);
  const current = await graphql();
  expect(current.from.outgoing).toEqual({ totalCount: 0, edges: [] });
  expect(current.from.mentions).toEqual({ totalCount: 0, edges: [], pageInfo: { hasNextPage: false, endCursor: null } });
  expect(current.decision.backlinks).toEqual({ totalCount: 0, edges: [] });
  expect(current.domain.backlinks).toEqual({ totalCount: 0, edges: [] });
  expect(await graphql({ recordedAt })).toEqual(initial);
});
