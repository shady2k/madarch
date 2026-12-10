/**
 * One publication unit's mention dictionary (ALX-3434, decision 0039 items 5 and 29): the writer reads the catalogue's
 * labels and synonyms once for the unit's writes, at one cutoff, and never once per write or once per naming kind. The
 * hints a write answers are the ones the graph held at that moment — including a label the same unit wrote a moment
 * earlier, and including a label the unit renamed just before the write that suggests it.
 *
 * The counts are the subject as much as the hints are: a fixture writing M entities of two naming kinds reads a
 * constant number of record batches, and one publication unit opens one transaction whatever number of entities it
 * writes.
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
import { putEntityAssertion, retractAssertion, writeContractOf, type WriteAnswer } from '../src/graph/graph-writes.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { publishValidatedManifests, validateProductManifests } from '../src/graph/manifest-publication.js';
import { closeTrace, openTrace, runInTrace } from '../src/obs/trace.js';
import { readTraceSpans } from '../src/obs/trace-report.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';

/**
 * Four naming kinds: a title-labelled kind with a domain, a key-labelled one, a kind whose label, synonyms and domain
 * are all mutable, and the immutable payload evidence cites.
 */
const MANIFEST = `value-types:
  fixture-names:
    storage: json
    schema:
      $schema: https://json-schema.org/draft/2020-12/schema
      $id: urn:madarch:value-type:fixture-names:v1
      type: array
      items: {type: string}
kinds:
  demo.term:
    source: graph
    origin: person
    title: title
    naming: { label: title, domain: domain }
    fields:
      - { name: title, type: text, producers: [person] }
      - { name: domain, type: text, nullable: true, producers: [person] }
      - { name: body, type: text, nullable: true, producers: [person] }
    key: []
  demo.area:
    source: graph
    origin: person
    title: name
    naming: { label: name, domain: field }
    fields:
      - { name: name, type: text, producers: [person] }
      - { name: field, type: text, nullable: true, producers: [person] }
    key: [name]
  demo.alias:
    source: graph
    origin: person
    title: label
    naming: { label: label, synonyms: aliases, domain: domain }
    fields:
      - { name: label, type: text, nullable: true, producers: [person] }
      - { name: aliases, type: json, nullable: true, schema: { $schema: https://json-schema.org/draft/2020-12/schema, $ref: urn:madarch:value-type:fixture-names:v1 }, producers: [person] }
      - { name: domain, type: text, nullable: true, producers: [person] }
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
    key: [digest]
`;

const CONVERSATION = 'The fixture conversation the writes of this file cite.\nSecond line.';

let root = '';
let folder = '';
let traceStore = '';
let owner: Awaited<ReturnType<typeof createTestDatabaseOwner>>;
let contract: GraphContract;
const agent = { producer: 'agent:fixture', version: 'session-1' };
const snapshotKey = { digest: sha256Hex(Buffer.from(CONVERSATION)) };
const evidence = [{ target: { kind: 'demo.snapshot', key: snapshotKey }, locator: { path: 'conversation.txt' } }];

/** The detailed trace the file asks for, as the process held it before: a batch is folded unless the record is detailed. */
let detail: string | undefined;

beforeAll(async () => {
  // The dictionary's read is one batched read, and a batch is folded into its boundary unless the record is detailed
  // (ALX-2211): the counts below need the reads themselves, and the variable is put back so no other file pays for it.
  detail = process.env['MADARCH_TRACE_DETAIL'];
  process.env['MADARCH_TRACE_DETAIL'] = '1';
  root = mkdtempSync(join(tmpdir(), 'madarch-mention-dictionary-'));
  folder = join(root, 'product');
  traceStore = join(root, 'trace');
  mkdirSync(join(folder, 'madarch'), { recursive: true });
  writeFolderManifest(folder, stringify(parse(MANIFEST)));
  execFileSync('git', ['init', '-q'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  execFileSync('git', ['add', '-A'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: folder, env: gitEnv(SAMPLE_IDENTITY) });
  const read = validateProductManifests(folder);
  if (!read.ok || read.value === undefined) throw new Error(`${folder}:1: the fixture product holds no manifest`);
  contract = writeContractOf(read.value.manifest);
  owner = await createTestDatabaseOwner({ graphContract: contract });
  await owner.transaction('write', async (tx) => {
    await bindTestWriteCapability(tx, contract);
    await publishGraphDrafts(tx, contract, { vertices: [{ kind: 'demo.snapshot', key: snapshotKey, values: { title: 'Fixture conversation', content: CONVERSATION }, producer: 'fixture', producerVersion: '1' }], removals: [] });
  });
  await publishValidatedManifests(owner, read.value);
}, 120_000);

afterAll(async () => {
  if (detail === undefined) delete process.env['MADARCH_TRACE_DETAIL'];
  else process.env['MADARCH_TRACE_DETAIL'] = detail;
  await owner?.close();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

/** One publication unit: everything the work writes inside one transaction of its own. */
async function publish<T>(runId: string, work: (tx: OuterTransaction) => Promise<T>): Promise<{ answer: T; spans: ReturnType<typeof readTraceSpans> }> {
  const trace = openTrace({ store: traceStore, runId, console: false });
  try {
    const answer = await runInTrace(trace, async () => await owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, contract);
      return await work(tx);
    }));
    closeTrace(trace);
    return { answer, spans: readTraceSpans(trace.file) };
  } finally { closeTrace(trace); }
}

/** The naming kinds of the fixture catalogue: the ones a write's mention dictionary is built from. */
const NAMING_KINDS: readonly string[] = ['demo.term', 'demo.area', 'demo.alias', 'demo.snapshot'];

/**
 * The record reads a publication unit sent for its mention dictionary: the reads the dictionary's own span opened, and
 * the per-kind reads a write of a naming kind still makes.
 */
function recordReads(spans: ReturnType<typeof readTraceSpans>): { dictionary: number; kinds: number } {
  const writeHints = new Set(spans.filter(span => span.name === 'graph.graph-writes.writeHints').map(span => span.spanId));
  return {
    dictionary: spans.filter(span => span.name === 'graph.records.batch' && span.parentSpanId !== undefined && writeHints.has(span.parentSpanId)).length,
    kinds: spans.filter(span => span.name === 'graph.records.kind' && NAMING_KINDS.includes(String(span.attributes['graph.kind']))).length,
  };
}

function transactions(spans: ReturnType<typeof readTraceSpans>): number {
  return spans.filter(span => span.name === 'db.transaction').length;
}

/** `count` entities of the two naming kinds, alternating, in one publication unit; the last one mentions the others. */
async function writeEntities(tx: OuterTransaction, count: number): Promise<void> {
  for (let index = 0; index < count - 1; index++) {
    if (index % 2 === 0) await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: `Alfa Circuit ${String(index)}`, domain: 'Fixtures' }, evidence });
    else await putEntityAssertion(tx, agent, { kind: 'demo.area', key: { name: `Bravo Field ${String(index)}` }, values: { field: 'Fixtures' }, evidence });
  }
  await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: `Closing note ${String(count)}`, body: 'Alfa Circuit 0 beside Bravo Field 1' }, evidence });
}

describe('the dictionary of one publication unit', () => {
  test('reads the naming kinds once for the unit, whatever number of entities the unit writes', async () => {
    const two = await publish('dictionary-two', tx => writeEntities(tx, 2));
    const eight = await publish('dictionary-eight', tx => writeEntities(tx, 8));
    // Before this change every write read each naming kind of the manifest again — eight writings of four kinds were
    // thirty-two reads — and every write read the published catalogue again.
    expect(recordReads(two.spans)).toEqual(recordReads(eight.spans));
    expect(recordReads(eight.spans)).toEqual({ dictionary: 1, kinds: 0 });
    // One publication unit is one transaction, whatever number of entities it writes.
    expect(transactions(two.spans)).toBe(transactions(eight.spans));
  }, 120_000);

  test('answers a label another kind of the same unit wrote, and a label the unit renamed before the write', async () => {
    const body = 'Bravo Field reads beside Alfa Circuit renamed';
    const hints = await publish('dictionary-hints', async (tx) => {
      // A label of another kind, written earlier in this same publication unit.
      const area = await putEntityAssertion(tx, agent, { kind: 'demo.area', key: { name: 'Bravo Field' }, values: { field: 'Fixtures' }, evidence });
      const term = await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: 'Alfa Circuit', domain: 'Fixtures' }, evidence });
      // The unit renames a label it already wrote: the dictionary that stood before the rename must not answer for it.
      await putEntityAssertion(tx, agent, { kind: 'demo.term', id: term.uid, values: { title: 'Alfa Circuit renamed' }, evidence });
      const note = await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: 'Note on a neighbour', body }, evidence });
      return { area, term, note };
    });
    const hinted = (hints.answer.note.hints ?? []).filter(hint => hint.path === '/body').map(hint => ({
      matched: body.slice(hint.start, hint.end),
      candidates: hint.candidates.map(candidate => ({ uid: candidate.uid, kind: candidate.kind, label: candidate.label, domain: candidate.domain })),
    }));
    // The label another kind wrote in this unit, then the one this unit renamed: the second is the renamed words, never
    // the ones the dictionary held before the rename.
    expect(hinted).toEqual([
      { matched: 'Bravo Field', candidates: [{ uid: hints.answer.area.uid!, kind: 'demo.area', label: 'Bravo Field', domain: 'Fixtures' }] },
      { matched: 'Alfa Circuit renamed', candidates: [{ uid: hints.answer.term.uid!, kind: 'demo.term', label: 'Alfa Circuit renamed', domain: 'Fixtures' }] },
    ]);
  }, 120_000);
});

/** The hints one write answers on a field, as the words it matched and the entities it offers the caller. */
function hintsOf(answered: WriteAnswer, text: string, path = '/body'): { matched: string; candidates: { uid: string; kind: string; label: string; domain: string }[] }[] {
  return (answered.hints ?? []).filter(hint => hint.path === path).map(hint => ({
    matched: Array.from(text).slice(hint.start, hint.end).join(''),
    candidates: hint.candidates.map(candidate => ({ uid: candidate.uid, kind: candidate.kind, label: candidate.label, domain: candidate.domain })),
  }));
}

/**
 * The dictionary answers what the graph holds after the unit's own write, not what it held when the unit read it
 * (madarch-38alt): a field the write clears is cleared, a label it empties keeps no words, a synonym list it replaces or
 * empties is the list the next write is answered with, an entity that lost its label still holds its domain and
 * synonyms, and a write the unit retracted is gone from the dictionary.
 */
describe('the dictionary of a unit that changes what an entity is called', () => {
  test('a write that clears a nullable domain takes the domain the graph no longer holds out of its hints', async () => {
    const body = 'Alfa Circuit reads';
    const answer = await publish('dictionary-domain-cleared', async (tx) => {
      const term = await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: 'Alfa Circuit', domain: 'Fixtures' }, evidence });
      // A nullable field cleared by `null`: the graph holds no domain after this write, so the dictionary may not answer
      // the one it held before it.
      await putEntityAssertion(tx, agent, { kind: 'demo.term', id: term.uid, values: { domain: null }, evidence });
      const note = await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: 'Alfa Circuit note', body }, evidence });
      return { term, note };
    });
    expect(hintsOf(answer.answer.note, body)).toEqual([
      { matched: 'Alfa Circuit', candidates: [{ uid: answer.answer.term.uid!, kind: 'demo.term', label: 'Alfa Circuit', domain: '' }] },
    ]);
  }, 120_000);

  test('a write that clears a nullable label takes its entity out of the dictionary', async () => {
    const body = 'Alias label beside Alias word';
    const answer = await publish('dictionary-label-cleared', async (tx) => {
      const alias = await putEntityAssertion(tx, agent, { kind: 'demo.alias', values: { label: 'Alias label', aliases: ['Alias word'], domain: 'Fixtures' }, evidence });
      await putEntityAssertion(tx, agent, { kind: 'demo.alias', id: alias.uid, values: { label: null }, evidence });
      const note = await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: 'After the clearing', body }, evidence });
      return { alias, note };
    });
    // No label, no name: neither the label it gave up nor a synonym may suggest an entity the graph no longer names.
    expect(hintsOf(answer.answer.note, body)).toEqual([]);
  }, 120_000);

  test('a label the unit empties keeps no synonym in the dictionary', async () => {
    const body = 'Alias synonym stands';
    const answer = await publish('dictionary-label-emptied', async (tx) => {
      const alias = await putEntityAssertion(tx, agent, { kind: 'demo.alias', values: { label: 'Alias kept', aliases: ['Alias synonym'], domain: 'Fixtures' }, evidence });
      // An empty text is a title a write may state: the entity has no name to be found by, though its row keeps the
      // synonyms.
      await putEntityAssertion(tx, agent, { kind: 'demo.alias', id: alias.uid, values: { label: '' }, evidence });
      const note = await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: 'After the emptying', body }, evidence });
      return { alias, note };
    });
    expect(hintsOf(answer.answer.note, body)).toEqual([]);
  }, 120_000);

  test('a label stated again after its entity lost it answers the domain and synonyms the graph holds', async () => {
    const body = 'Alias second beside Alias synonym';
    const answer = await publish('dictionary-label-returned', async (tx) => {
      const alias = await putEntityAssertion(tx, agent, { kind: 'demo.alias', values: { label: 'Alias first', aliases: ['Alias synonym'], domain: 'Fixtures' }, evidence });
      await putEntityAssertion(tx, agent, { kind: 'demo.alias', id: alias.uid, values: { label: '' }, evidence });
      // The label comes back without the write repeating the domain or the synonyms: they are what the graph holds, not
      // what this write stated.
      await putEntityAssertion(tx, agent, { kind: 'demo.alias', id: alias.uid, values: { label: 'Alias second' }, evidence });
      const note = await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: 'After the return', body }, evidence });
      return { alias, note };
    });
    expect(hintsOf(answer.answer.note, body)).toEqual([
      { matched: 'Alias second', candidates: [{ uid: answer.answer.alias.uid!, kind: 'demo.alias', label: 'Alias second', domain: 'Fixtures' }] },
      { matched: 'Alias synonym', candidates: [{ uid: answer.answer.alias.uid!, kind: 'demo.alias', label: 'Alias second', domain: 'Fixtures' }] },
    ]);
  }, 120_000);

  test('synonyms replaced and cleared while the label is away are the ones the next write answers', async () => {
    const replaced = 'Alias anchor beside Alias old one and Alias new one';
    const cleared = 'Alias anchor beside Alias new one';
    const answer = await publish('dictionary-synonyms', async (tx) => {
      const alias = await putEntityAssertion(tx, agent, { kind: 'demo.alias', values: { label: 'Alias anchor', aliases: ['Alias old one', 'Alias old two'], domain: 'Fixtures' }, evidence });
      await putEntityAssertion(tx, agent, { kind: 'demo.alias', id: alias.uid, values: { label: '' }, evidence });
      await putEntityAssertion(tx, agent, { kind: 'demo.alias', id: alias.uid, values: { aliases: ['Alias new one'] }, evidence });
      await putEntityAssertion(tx, agent, { kind: 'demo.alias', id: alias.uid, values: { label: 'Alias anchor' }, evidence });
      const replacedNote = await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: 'After the replacing', body: replaced }, evidence });
      // Clearing the list is a statement too: the words the graph no longer holds suggest nobody.
      await putEntityAssertion(tx, agent, { kind: 'demo.alias', id: alias.uid, values: { aliases: [] }, evidence });
      const clearedNote = await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: 'After the clearing', body: cleared }, evidence });
      return { alias, replacedNote, clearedNote };
    });
    const anchor = { uid: answer.answer.alias.uid!, kind: 'demo.alias', label: 'Alias anchor', domain: 'Fixtures' };
    expect(hintsOf(answer.answer.replacedNote, replaced)).toEqual([
      { matched: 'Alias anchor', candidates: [anchor] },
      { matched: 'Alias new one', candidates: [anchor] },
    ]);
    expect(hintsOf(answer.answer.clearedNote, cleared)).toEqual([{ matched: 'Alias anchor', candidates: [anchor] }]);
  }, 120_000);

  test('a label the same transaction retracted is gone from the dictionary', async () => {
    const body = 'Alias retracted stands';
    const answer = await publish('dictionary-retraction', async (tx) => {
      const alias = await putEntityAssertion(tx, agent, { kind: 'demo.alias', values: { label: 'Alias retracted', aliases: ['Alias withdrawn'], domain: 'Fixtures' }, evidence });
      // A retraction changes what the graph holds, and it does not go through `writeHints`: the dictionary may not stand.
      const retracted = await retractAssertion(tx, agent, { entity: { kind: 'demo.alias', id: alias.uid, fields: ['label'] }, evidence });
      const note = await putEntityAssertion(tx, agent, { kind: 'demo.term', values: { title: 'After the retraction', body }, evidence });
      return { alias, retracted, note };
    });
    expect(answer.answer.retracted.retracted).toBe(true);
    expect(hintsOf(answer.answer.note, body)).toEqual([]);
  }, 120_000);
});
