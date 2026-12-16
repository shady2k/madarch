/**
 * The reads a fill's turn makes are one statement per question, not one per kind, row or key (decision 0035 item 15,
 * decision 0039 item 25): a plugin's facts, its catalogue lookups and its key-edge references are batched, so the
 * number of statements depends on the shape of the question, never on how much the graph holds.
 */
import { expect, test } from 'bun:test';
import { assertionValueTableName, generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { producerFacts } from '../src/graph/producer-facts.js';
import { pluginGraphValues } from '../src/graph/plugin-turns.js';
import { readKindsAssertions } from '../src/graph/records.js';
import { answerPluginGraphQuery, pluginGraphAnswerer } from '../src/fill/plugin-turns.js';
import { parseKinds } from '../src/product/manifest/kinds.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { SqlExecutor } from '../src/sql-driver.js';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';

const kinds = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
const contract: GraphContract = {
  vertex: [
    ...kinds.map(name => ({ name, table: generatedTableName(name, 'vertex'), key: ['name'], fields: [{ name: 'name', type: 'text' as const }, { name: 'note', type: 'text' as const, nullable: true }], capability: 'fixture' })),
    // A kind whose key is not unique on its own: two notes may carry one name under two owners, and only the key
    // edge tells them apart.
    { name: 'note', table: generatedTableName('note', 'vertex'), key: ['name'], keyEdges: [{ role: 'owner', edge: 'owns', direction: 'from' as const, onDelete: 'restrict' as const }], fields: [{ name: 'name', type: 'text' as const }, { name: 'note', type: 'text' as const, nullable: true }], capability: 'fixture' },
    { name: 'owner', table: generatedTableName('owner', 'vertex'), key: ['name'], fields: [{ name: 'name', type: 'text' as const }], capability: 'fixture' },
  ],
  edge: [{ name: 'owns', table: generatedTableName('owns', 'edge'), from: ['note'], to: ['owner'], fields: [], repeats: false, cardinality: { from: 'many' as const, to: 'one' as const }, labels: { en: { out: 'owned by', in: 'owns' }, ru: { out: 'owned by', in: 'owns' } }, capability: 'fixture' }],
  dictionary: [],
};

/** An owner that runs the same work and remembers each SQL statement, its parameters and returned rows. */
function counting(owner: DatabaseOwner) {
  const statements: string[] = [];
  const rows: number[] = [];
  const identities: { sql: string; parameters?: readonly unknown[] }[] = [];
  return { statements, rows, identities, owner: {
    transaction: async <Result>(kind: 'write' | 'snapshot', work: (tx: SqlExecutor) => Promise<Result>): Promise<Result> =>
      await owner.transaction(kind, tx => work({ query: async <Row extends object>(sql: string, parameters?: readonly unknown[]) => {
        statements.push(sql);
        if (sql.startsWith('SELECT 0::integer AS request_index') && sql.includes(' FROM node n')) {
          identities.push({ sql, ...(parameters === undefined ? {} : { parameters }) });
        }
        const result = await tx.query<Row>(sql, parameters);
        rows.push(result.rows.length);
        return result;
      } })),
  } as unknown as DatabaseOwner };
}

type PlanNode = {
  readonly 'Relation Name'?: string;
  readonly 'Index Name'?: string;
  readonly 'Index Cond'?: string;
  readonly 'Actual Loops': number;
  readonly 'Actual Rows': number;
  readonly 'Rows Removed by Filter'?: number;
  readonly 'Rows Removed by Index Recheck'?: number;
  readonly Plans?: readonly PlanNode[];
};

function planNodes(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(planNodes)];
}

function examined(node: PlanNode): number {
  return node['Actual Loops'] * (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0) + (node['Rows Removed by Index Recheck'] ?? 0));
}

/** Add unrelated identities of the queried kind through the graph writer. */
async function addBackground(owner: DatabaseOwner, from: number, to: number): Promise<void> {
  for (let start = from; start <= to; start += 512) {
    const length = Math.min(512, to - start + 1);
    await owner.transaction('write', async tx => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, {
        vertices: Array.from({ length }, (_, offset) => ({
          kind: 'alpha', key: { name: `background-${start + offset}` },
          validFrom: '2020-01-01', producer: 'fixture', producerVersion: '1',
        })),
        removals: [],
      });
    });
  }
  await owner.exec('ANALYZE node');
}

const seed = async (owner: DatabaseOwner, perKind: number): Promise<void> => await owner.transaction('write', async tx => {
  await bindTestWriteCapability(tx, contract);
  for (const name of kinds) {
    await publishGraphDrafts(tx, contract, { vertices: Array.from({ length: perKind }, (_, index) => ({ kind: name, key: { name: `${name}-${String(index)}` }, values: { note: `${name} ${String(index)}` }, validFrom: '2020-01-01', producer: 'fixture', producerVersion: '1' })), removals: [] });
  }
});

/** One note under each of the given owners, all of them carrying the same name. */
const notes = async (owner: DatabaseOwner, owners: readonly number[]): Promise<void> => await owner.transaction('write', async tx => {
  await bindTestWriteCapability(tx, contract);
  const held = owners.map(index => ({ kind: 'owner', key: { name: `owner-${String(index)}` } }));
  await publishGraphDrafts(tx, contract, {
    vertices: [
      ...held.map(ref => ({ ...ref, producer: 'fixture', producerVersion: '1' })),
      ...owners.map((index, position) => ({ kind: 'note', key: { name: 'note-0' }, keyEdges: { owner: held[position]! }, values: { note: `note ${String(index)}` }, producer: 'fixture', producerVersion: '1' })),
    ],
    removals: [],
  });
});

test('a producer facts read answers every kind in one assertion statement', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    await seed(owner, 2);
    const read = async (requested: readonly string[]): Promise<string[]> => {
      const { owner: counted, statements } = counting(owner);
      const facts = await producerFacts(counted, contract, '019a0000-0000-7000-8000-000000000002', requested, []);
      expect(facts.vertices.length).toBeGreaterThan(0);
      return statements;
    };
    const two = await read(kinds.slice(0, 2));
    const all = await read(kinds);
    const valueTables = kinds.map(name => assertionValueTableName(name, 'vertex', 'note'));
    // One statement carries both kinds' typed values: the batch is the statement, not the loop.
    expect(two.filter(sql => sql.includes(valueTables[0]!) && sql.includes(valueTables[1]!))).toHaveLength(1);
    expect(all.filter(sql => sql.includes(valueTables[0]!) && sql.includes(valueTables[5]!))).toHaveLength(1);
    // The same kinds with more rows answer in the same number of statements.
    await seed(owner, 18);
    expect(await read(kinds)).toHaveLength(all.length);
  } finally { await owner.close(); }
}, 60_000);

test('a catalogue value lookup costs the same with two candidates of one key and with twenty', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    await notes(owner, [0, 1]);
    const read = async (): Promise<string[]> => {
      const { owner: counted, statements } = counting(owner);
      // Both candidates carry the name `note-0`; the owner edge chooses, so every candidate's key edge is read.
      expect(await pluginGraphValues(counted, contract, 'note', 'note', [{
        key: { name: 'note-0' }, keyEdges: { owner: { kind: 'owner', key: { name: 'owner-1' } } },
      }])).toEqual([{ ok: true, value: 'note 1' }]);
      return statements;
    };
    const two = await read();
    // One statement for the rows and one for their key edges, whatever the number of candidates.
    expect(two.filter(sql => sql.includes('WITH batches AS MATERIALIZED'))).toHaveLength(2);
    await notes(owner, Array.from({ length: 18 }, (_, index) => index + 2));
    const many = await read();
    expect(many).toHaveLength(two.length);
  } finally { await owner.close(); }
}, 60_000);


test('a replayed value batch reads only requested keys and preserves per-item results', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    await seed(owner, 4);
    const manifest = parseKinds('kinds: {}', 'fixture.yaml', import.meta.dir);
    const read = async (keys: readonly string[]) => {
      const { owner: counted, statements, rows, identities } = counting(owner);
      const answerer = pluginGraphAnswerer({ owner: counted, contract, manifest });
      const args = keys.map(name => ({ kind: 'alpha', key: { name }, field: 'note' }));
      const [answer] = await answerPluginGraphQuery(answerer, JSON.stringify({ read: 'plugin', method: 'values', args: [args] }));
      expect(answer).toEqual(keys.map(name => ({ ok: true, value: name === 'missing' ? null : `alpha ${name.slice('alpha-'.length)}` })));
      expect(identities).toHaveLength(1);
      return { statements: statements.length, rows: rows.reduce((total, count) => total + count, 0), identity: identities[0]! };
    };
    const keys = ['alpha-0', 'alpha-1', 'alpha-1', 'missing', 'alpha-2'];
    await addBackground(owner, 1, 1_024);
    const small = await read(keys);
    expect(small.statements).toBe((await read(['alpha-0'])).statements);
    async function explain({ sql, parameters }: typeof small.identity) {
      const { rows } = await owner.transaction('snapshot', tx =>
        tx.query<{ 'QUERY PLAN': { Plan: PlanNode }[] }>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, parameters));
      const plan = planNodes(rows[0]!['QUERY PLAN'][0]!.Plan);
      const indexes = plan.filter(node => node['Index Name'] === 'node_entity_key_hash');
      expect(indexes.some(node => node['Index Cond']?.includes('entity_id') && node['Index Cond']?.includes('jsonb_hash_extended'))).toBe(true);
      const heap = plan.filter(node => node['Relation Name'] === 'node').reduce((count, node) => count + examined(node), 0);
      // A bitmap path visits index candidates and then the heap. Count the larger side so neither can hide a scan.
      const bitmap = indexes.filter(node => node['Relation Name'] === undefined).reduce((count, node) => count + examined(node), 0);
      const candidates = Math.max(heap, bitmap);
      console.info('Exact-key identity access', { candidates, conditions: indexes.map(node => node['Index Cond']) });
      return candidates;
    }
    const smallWork = await explain(small.identity);
    await addBackground(owner, 1_025, 6_144);
    const large = await read(keys);
    expect(large).toEqual(small);
    expect(large.rows).toBeLessThan(20);
    expect(smallWork).toBe(3);
    expect(await explain(large.identity)).toBe(smallWork);
  } finally { await owner.close(); }
}, 60_000);

test('full and partial keys admit each matching identity once', async () => {
  const owner = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    await seed(owner, 2);
    const [rows] = await owner.transaction('snapshot', tx => readKindsAssertions(tx, [{
      sort: 'vertex', kind: 'alpha', fields: [], subjectKeys: [{ name: 'alpha-0' }, {}, { name: 'alpha-0' }],
    }], { contract }));
    expect(rows!.map(row => row.key['name']).sort()).toEqual(['alpha-0', 'alpha-1']);
  } finally { await owner.close(); }
});
