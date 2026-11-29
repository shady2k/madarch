/**
 * The store a publication's dispute reconciliation is measured on: contested `sample` slots, retained evidence, and the
 * artifacts a decision appends — written the way a fill writes them, so a read or a publication meets them as its own
 * (madarch-47vw.8).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMPTY_CONTRACT, generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { startupBinding, validateProductManifests, type ValidatedManifests } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts, writeAssertion } from '../src/graph/write.js';
import { reconcileDisputes } from '../src/graph/disputes.js';
import { readKindAssertions } from '../src/graph/records.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { newUid } from '../src/graph/uid.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import type { TestDatabaseOwner } from './test-database.js';

const sample = { name: 'sample', table: generatedTableName('sample', 'vertex'), key: ['name'], capability: 'fixture',
  fields: [{ name: 'name', type: 'text' as const }, { name: 'amount', type: 'integer' as const }] };
export const contract: GraphContract = withManifestContract({ ...EMPTY_CONTRACT, vertex: [sample] });

export interface Item { readonly name: string; readonly amount: number }

/** A product folder whose kinds are a document kind the publication publishes; `extra` adds one more kind. */
export function productFolder(extra = false): string {
  const folder = mkdtempSync(join(tmpdir(), 'alx2117-'));
  mkdirSync(join(folder, 'madarch'));
  mkdirSync(join(folder, 'templates'));
  writeFileSync(join(folder, 'templates', 'term.md'), '# Term');
  writeFolderManifest(folder, `kinds:\n  term:\n    source: document\n    terms: ["docs/*.md"]\n${extra ? '  mock:\n    source: document\n    terms: ["docs/*.md"]\n' : ''}`);
  writeFileSync(join(folder, 'madarch', 'workflows.yaml'), 'workflows:\n  future: { status: planned, stages: [] }\n');
  execFileSync('git', ['init', '-q', folder]);
  execFileSync('git', ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-qm', 'fixture']);
  return folder;
}

export async function validatedOf(folder: string): Promise<ValidatedManifests> {
  const read = validateProductManifests(folder);
  if (!read.ok || read.value === undefined) throw new Error(JSON.stringify(read));
  return read.value;
}

/** One source's answer for a set of items, reconciled exactly as a fill reconciles its own writes. */
async function answer(owner: TestDatabaseOwner, producer: string, items: readonly Item[]): Promise<void> {
  await owner.transaction('write', async tx => {
    const { contract: bound } = await startupBinding(tx, contract, producer);
    await publishGraphDrafts(tx, bound, { vertices: items.map(item => ({
      kind: 'sample', key: { name: item.name }, values: { amount: item.amount }, validFrom: '2020-01-01T00:00:00Z',
      producer: 'fixture', producerVersion: '1' })), removals: [] });
    await reconcileDisputes(tx, bound);
  });
}

/** One contested slot: two sources disagreeing on `amount`. */
export async function contest(owner: TestDatabaseOwner, items: readonly Item[]): Promise<void> {
  await answer(owner, 'fixture-a', items.map(item => ({ ...item, amount: 1 })));
  await answer(owner, 'fixture-b', items.map(item => ({ ...item, amount: 2 })));
}

export async function subjectIdOf(owner: TestDatabaseOwner, name: string): Promise<number> {
  return await owner.transaction('snapshot', async tx => Number((await tx.query<{ id: string }>(
    `SELECT n.id::text AS id FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='sample' AND n.key->>'name'=$1`, [name])).rows[0]!.id));
}

/** The retained bytes a resolution cites: an immutable snapshot whose digest is its key. */
export async function retain(owner: TestDatabaseOwner, content: string): Promise<string> {
  const digest = createHash('sha256').update(content).digest('hex');
  await owner.transaction('write', async tx => {
    const { contract: bound } = await startupBinding(tx, contract, 'fixture-evidence');
    await publishGraphDrafts(tx, bound, { vertices: [{ kind: 'system.content-snapshot', key: { digest }, values: { content },
      producer: 'fixture', producerVersion: '1' }], removals: [] });
  });
  return digest;
}

/**
 * The answer one contest gets: a resolution pinned to both candidates, the decision's own statement of the chosen value,
 * and the evidence it was judged on — the artifacts a resolve appends.
 */
export async function resolveSlot(owner: TestDatabaseOwner, name: string, chosenValue: number, digest: string): Promise<void> {
  await owner.transaction('write', async tx => {
    const { contract: bound } = await startupBinding(tx, contract, 'fixture-judge');
    const now = new Date().toISOString();
    const subject = Number((await tx.query<{ id: string }>(`SELECT n.id::text AS id FROM node n JOIN entity k ON k.id=n.entity_id
      WHERE k.name='sample' AND n.key->>'name'=$1`, [name])).rows[0]!.id);
    const [question] = await readKindAssertions(tx, 'vertex', 'system.dispute-question', ['state', 'segment_from', 'segment_to'],
      { contract: bound, validAt: now, recordedAt: now });
    if (question === undefined) throw new Error(`${import.meta.path}: no question was opened for ${name}`);
    const rows = await loadAssertions(tx, 'vertex', 'sample', ['amount'], [subject], { validAt: now, recordedAt: now, contexts: [1] });
    const candidates = rows.filter(row => row.operation === 'assert');
    const chosen = candidates.find(row => row.value === chosenValue);
    if (chosen === undefined) throw new Error(`${import.meta.path}: ${name} holds no amount assertion of ${String(chosenValue)}`);
    const segment = { from: String(question.values['segment_from']), to: question.values['segment_to'] === null ? null : String(question.values['segment_to']) };
    const decisionUid = await writeAssertion(tx, bound, { sort: 'vertex', kind: 'sample', subjectId: String(subject), property: 'amount',
      operation: 'assert', value: chosen.value, validFrom: segment.from, validTo: segment.to ?? undefined }, 1);
    const uid = newUid();
    const resolution = { kind: 'system.dispute-resolution', uid, key: {} };
    const questionRef = { kind: 'system.dispute-question', uid: question.uid, key: {} };
    await publishGraphDrafts(tx, bound, {
      vertices: [{ ...resolution, values: { segment_from: segment.from, segment_to: segment.to, rationale: 'Reviewed against retained bytes' },
        evidence: [{ target: { kind: 'system.content-snapshot', key: { digest } } }], validFrom: '0001-01-01T00:00:00.000Z', producer: 'fixture', producerVersion: '1' }],
      edges: [
        { kind: 'system.dispute-resolution-question', from: resolution, to: questionRef, discriminator: question.uid },
        { kind: 'system.dispute-question-resolution', from: questionRef, to: resolution, discriminator: uid },
        ...candidates.map(row => ({ kind: 'system.resolution-judged', from: resolution, to: { kind: 'system.assertion', uid: row.id, key: {} }, discriminator: row.id })),
        { kind: 'system.dispute-chosen', from: resolution, to: { kind: 'system.assertion', uid: chosen.id, key: {} }, discriminator: chosen.id },
        { kind: 'system.resolution-assertion', from: resolution, to: { kind: 'system.assertion', uid: decisionUid, key: {} }, discriminator: decisionUid },
      ].map(edge => ({ ...edge, validFrom: '0001-01-01T00:00:00.000Z', producer: 'fixture', producerVersion: '1' })),
      removals: [],
    });
    await reconcileDisputes(tx, bound);
  });
}

/**
 * A large retained dispute corpus: both sources state a value for every item, and the questions are recorded as a
 * reconciliation records them. A full judgement per slot is what the code under test does; seeding it per slot would only
 * make the fixture the subject (madarch-47vw.8).
 */
export async function seedDisputes(owner: TestDatabaseOwner, items: readonly Item[]): Promise<void> {
  await owner.transaction('write', async tx => {
    const { contract: first } = await startupBinding(tx, contract, 'fixture-a');
    await publishGraphDrafts(tx, first, { vertices: items.map(item => ({ kind: 'sample', key: { name: item.name }, values: { amount: 1 },
      validFrom: '2020-01-01T00:00:00Z', producer: 'fixture', producerVersion: '1' })), removals: [] });
    const { contract: second } = await startupBinding(tx, contract, 'fixture-b');
    await publishGraphDrafts(tx, second, { vertices: items.map(item => ({ kind: 'sample', key: { name: item.name }, values: { amount: 2 },
      validFrom: '2020-01-01T00:00:00Z', producer: 'fixture', producerVersion: '1' })), removals: [] });
    const attached = (await tx.query<{ subject_id: string; assertion: string }>(`SELECT n.id::text AS subject_id,assertion_node.uid::text AS assertion
      FROM node n JOIN entity k ON k.id=n.entity_id AND k.name='sample'
      JOIN edge attachment ON attachment.to_node=n.id AND attachment.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')
      JOIN assertion_vertex_subject av ON av.subject_edge_id=attachment.id
      JOIN assertion a ON a.assertion_id=av.assertion_id
      JOIN node assertion_node ON assertion_node.id=a.assertion_id
      WHERE n.key->>'name'=ANY($1::text[]) AND a.property='amount' ORDER BY n.id,a.assertion_id`, [items.map(item => item.name)])).rows;
    const slots = new Map<string, string[]>();
    for (const row of attached) slots.set(row.subject_id, [...(slots.get(row.subject_id) ?? []), row.assertion]);
    const questions = [...slots.values()].filter(assertions => assertions.length === 2).map(assertions => ({ uid: newUid(), assertions }));
    const questionRef = (uid: string) => ({ kind: 'system.dispute-question', uid, key: {} });
    await publishGraphDrafts(tx, second, {
      // The question's own statements stand from the beginning, as a decision's do; its segment names the era it judges.
      vertices: questions.map(question => ({ ...questionRef(question.uid),
        values: { property: 'amount', language: null, segment_from: '2020-01-01T00:00:00.000Z', segment_to: null, state: 'OPEN' },
        validFrom: '0001-01-01T00:00:00.000Z', producer: 'fixture', producerVersion: '1' })),
      edges: questions.flatMap(question => [
        { kind: 'system.dispute-anchor', from: questionRef(question.uid), to: { kind: 'system.assertion', uid: question.assertions[0]!, key: {} }, discriminator: question.assertions[0]! },
        ...question.assertions.map(uid => ({ kind: 'system.dispute-candidate', from: questionRef(question.uid), to: { kind: 'system.assertion', uid, key: {} }, discriminator: uid })),
      ].map(edge => ({ ...edge, validFrom: '0001-01-01T00:00:00.000Z', producer: 'fixture', producerVersion: '1' }))),
      removals: [],
    });
  });
}

/** The publication whose declarations state the evidence-support binding: the one change that revalidates the store whole. */
export async function supportChange(folder: string, direction: 'from' | 'to' = 'from'): Promise<ValidatedManifests> {
  const validated = await validatedOf(folder);
  const role = { kind: 'system.content-snapshot', fields: {}, line: 1, edges: { about: { kind: 'justifies', direction, line: 1 } } };
  const manifest = { ...validated.manifest, semanticBindings: new Map([['evidence-support', role]]) };
  const vertices = validated.vertices.map(vertex => vertex.kind === 'manifest.catalogue' && vertex.key['name'] === 'product'
    ? { ...vertex, values: { ...vertex.values, declaration: JSON.stringify(manifest, (_key, value) => value instanceof Map ? { $map: [...value] } : value) } }
    : vertex);
  return { ...validated, manifest, vertices };
}
