import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { reconciliationBatches, reconciliationGroupBatches, batchPreconditions, PLUGIN_MESSAGE_BYTES, type ContractDeclaration, type EntityRef, type FactsOperation, type Precondition, type ReconciliationGroup, type ReconciliationWrite } from '../src/plugin-sdk.js';

const unit = { unitId: 'scan-7', kind: 'scan', key: { id: 'source' } };
const vertex = (id: string): EntityRef => ({ kind: 'item', key: { id } });
const contract = (bound: 'one' | 'optional' | 'some' | 'many' = 'one'): ContractDeclaration => ({
  vertices: [{ kind: 'item', key: ['id'] }],
  edges: [{ kind: 'in', from: 'item', to: 'item', cardinality: { from: 'many', to: bound }, labels: { en: { out: 'in', in: 'holds' }, ru: { out: 'in', in: 'holds' } } }],
});
const add = (id: string): ReconciliationWrite => ({ operation: 'add', vertex: vertex(id) });
const batches = (writes: ReconciliationWrite[], declaration = contract()) => [...reconciliationBatches(writes, declaration, unit)];
const edge = (from: string, to: string) => ({ kind: 'in', from: vertex(from), to: vertex(to) });

test('499 independent vertices leave a two-fact required group whole in the second batch', () => {
  const child = add('z-child');
  const required: ReconciliationWrite = { operation: 'add', edge: edge('z-child', 'existing') };
  const result = batches([...Array.from({ length: 499 }, (_, i) => add(String(i).padStart(3, '0'))), child, required]);
  expect(result).toHaveLength(2);
  expect(result[0]!.vertices).toHaveLength(499);
  expect(result[0]!.edges).toBeUndefined();
  expect(result[1]).toEqual({ vertices: [child.vertex!], edges: [required.edge!] });
});

test('a required edge keeps both new endpoints together at the batch boundary', () => {
  const required = edge('a', 'b');
  const result = batches([...Array.from({ length: 498 }, (_, i) => add(String(i).padStart(3, '0'))), add('a'), add('b'), { operation: 'add', edge: required }], contract('one'));
  expect(result).toHaveLength(2);
  expect(result[0]!.vertices).toHaveLength(498);
  expect(result[0]!.edges).toBeUndefined();
  expect(result[1]).toEqual({ vertices: [vertex('a'), vertex('b')], edges: [required] });
});

test('new parents stay with their child and precede it even across lexical kind order', () => {
  const parent = { kind: 'z-parent', key: { id: 'p' } };
  const child = { kind: 'a-child', key: { id: 'c' }, keyEdges: { parent } };
  const result = batches([{ operation: 'add', vertex: child }, { operation: 'add', vertex: parent }]);
  expect(result).toEqual([{ vertices: [parent, child] }]);
});

for (const bound of ['one', 'optional'] as const) test(`${bound} target replacement stays in one group at a boundary`, () => {
  const replacement = edge('child', 'new');
  const old = edge('child', 'old');
  const result = batches([...Array.from({ length: 499 }, (_, i) => add(String(i).padStart(3, '0'))), { operation: 'add', edge: replacement }, { operation: 'remove', edge: old }], contract(bound));
  expect(result).toHaveLength(2);
  expect(result[1]).toEqual({ edges: [replacement], edgeRemovals: [old] });
});

test('retirement drops incident edge retractions and retires children before parents', () => {
  const parent = vertex('a-parent');
  const child = { ...vertex('z-child'), keyEdges: { parent } };
  const result = batches([{ operation: 'remove', vertex: parent }, { operation: 'remove', vertex: child }, { operation: 'remove', edge: { kind: 'in', from: child, to: parent } }]);
  expect(result).toEqual([{ removals: [child, parent] }]);
});

test('independent phases remain additions, edges, edge retractions, retirements', () => {
  const result = batches([{ operation: 'remove', vertex: vertex('retired') }, { operation: 'remove', edge: edge('old', 'target') }, { operation: 'add', edge: edge('new', 'target') }, add('new')], contract('many'));
  expect(result).toEqual([{ vertices: [vertex('new')], edges: [edge('new', 'target')] }, { edgeRemovals: [edge('old', 'target')] }, { removals: [vertex('retired')] }]);
});

test('permutations give identical batches and content keys in code-point order', () => {
  const writes = [add('𐀀'), add(''), add('a'), { operation: 'add', edge: edge('a', 'existing') } as ReconciliationWrite];
  const first = batches(writes);
  const second = batches([...writes].reverse());
  expect(first).toEqual(second);
  const keys = (operations: typeof first) => operations.map(operation => createHash('sha256').update(JSON.stringify(operation)).digest('hex'));
  expect(keys(first)).toEqual(keys(second));
  expect(first[0]!.vertices!.map(fact => fact.key['id'])).toEqual(['a', '', '𐀀']);
});

test('a fact whose body outweighs one message travels alone, for the request that carries it to refuse', () => {
  // A body heavier than the whole message the host reads can never travel, and the group is never split: the packer hands
  // it as one operation, and the request formed from it is weighed — named by its id and its exact size — before it is
  // written (ALX-2170). The packer names no refusal here: a refusal would have to carry the group name the host cannot
  // read back, and killing the session is worse than failing the unit.
  const huge = { operation: 'add' as const, vertex: { ...vertex('huge'), values: { text: '界'.repeat(400_000) } } };
  const result = batches([huge]);
  expect(result).toHaveLength(1);
  expect(result[0]!.vertices).toEqual([huge.vertex]);
  expect(Buffer.byteLength(JSON.stringify(result[0]))).toBeGreaterThan(PLUGIN_MESSAGE_BYTES);
});

test('a pack is measured with the terms attached to it, so two large facts are not glued into one request', () => {
  // Two `item` vertices with keys of 262 050 ASCII bytes hold a body of 524 222 bytes, and a read that covers the kind and
  // holds no fact names both keys again in the terms: one pack would weigh 1 048 640 bytes, past the message the host
  // reads, while each request alone weighs 524 426. The boundary is chosen with the terms (ALX-2170, ALX-2173 review).
  const scanning = { unitId: 'batch', kind: 'item', key: {} };
  const terms = (operation: FactsOperation): readonly Precondition[] => batchPreconditions(operation, 'item', { coverage: { vertices: { kind: 'item' }, edges: [] } });
  const large = (id: string): ReconciliationWrite => ({ operation: 'add', vertex: { kind: 'item', key: { id }, values: { text: 'x' } } });
  const result = [...reconciliationBatches([large('a'.repeat(262_050)), large('b'.repeat(262_050))], contract(), scanning, terms)];
  expect(result).toHaveLength(2);
  expect(result.map(operation => operation.vertices!.length)).toEqual([1, 1]);
  const request = (operation: FactsOperation, preconditions: readonly Precondition[]): number => Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id: 'plugin-2', method: 'facts.apply', params: { unitId: 'batch', input: { key: `reconcile-${'0'.repeat(64)}`, operation, ...(preconditions.length === 0 ? {} : { preconditions }) } } }));
  expect(result.every(operation => request(operation, terms(operation)) <= PLUGIN_MESSAGE_BYTES)).toBe(true);
  // The same facts in one pack weigh more than the host reads, so the terms are what decides where the pack ends.
  expect(request({ vertices: result.flatMap(operation => operation.vertices ?? []) }, result.flatMap(operation => terms(operation)))).toBeGreaterThan(PLUGIN_MESSAGE_BYTES);
});

test('a group past the 512 KiB packing target travels alone, and never takes a neighbour with it', () => {
  const wide = { ...vertex('wide'), values: { text: '界'.repeat(180_000) } };
  const result = batches([add('a'), { operation: 'add', vertex: wide }, add('z')]);
  expect(result).toHaveLength(3);
  expect(result[1]!.vertices).toEqual([wide]);
  expect(Buffer.byteLength(JSON.stringify(result[1]))).toBeGreaterThan(512 * 1024);
  expect(Buffer.byteLength(JSON.stringify(result[1]))).toBeLessThanOrEqual(PLUGIN_MESSAGE_BYTES);
});

test('a group over 500 facts goes alone, and one whose body outweighs one message travels alone too', () => {
  const child = add('z-child');
  const edges: ReconciliationWrite[] = Array.from({ length: 500 }, (_, i) => ({ operation: 'add', edge: edge('z-child', String(i)) }));
  const result = batches([add('a'), child, ...edges], contract('some'));
  expect(result).toHaveLength(2);
  expect(result[1]!.vertices).toEqual([child.vertex!]);
  expect(result[1]!.edges).toHaveLength(500);
  // 500 edges of about 2.2 KiB each: one atomic group over the message the host reads. The packer never splits it and never
  // glues a neighbour to it; the request formed from it is weighed before it is written (ALX-2170).
  const oversized = batches([child, ...edges.map(write => ({ ...write, edge: { ...write.edge!, values: { text: 'x'.repeat(2200) } } }))], contract('some'));
  expect(oversized).toHaveLength(1);
  expect(Buffer.byteLength(JSON.stringify(oversized[0]))).toBeGreaterThan(PLUGIN_MESSAGE_BYTES);
});

test('UTF-8 byte accounting includes array punctuation and accepts an exact byte boundary', () => {
  const base = { ...vertex('a'), values: { text: '' } };
  const overhead = Buffer.byteLength(JSON.stringify({ vertices: [base] }));
  const exact = { ...base, values: { text: 'x'.repeat(512 * 1024 - overhead) } };
  const result = batches([{ operation: 'add', vertex: exact }, add('b')]);
  expect(result).toHaveLength(2);
  expect(Buffer.byteLength(JSON.stringify(result[0]))).toBe(512 * 1024);
});

test('empty differences send no operation and exactly 500 facts fit together', () => {
  expect(batches([])).toEqual([]);
  const result = batches(Array.from({ length: 500 }, (_, i) => add(String(i).padStart(3, '0'))));
  expect(result).toHaveLength(1);
  expect(result[0]!.vertices).toHaveLength(500);
});

test('a second group can fill the byte limit exactly without an early flush', () => {
  const first = vertex('a');
  const base = { ...vertex('b'), values: { text: '' } };
  const overhead = Buffer.byteLength(JSON.stringify({ vertices: [first, base] }));
  const second = { ...base, values: { text: 'x'.repeat(512 * 1024 - overhead) } };
  const result = batches([{ operation: 'add', vertex: first }, { operation: 'add', vertex: second }]);
  expect(result).toHaveLength(1);
  expect(Buffer.byteLength(JSON.stringify(result[0]))).toBe(512 * 1024);
});

test('replacement stays with retirement of the old target even when its incident retraction is implicit', () => {
  const replacement = edge('child', 'new');
  const result = batches([{ operation: 'add', edge: replacement }, { operation: 'remove', edge: edge('child', 'old') }, { operation: 'remove', vertex: vertex('old') }]);
  expect(result).toEqual([{ edges: [replacement], removals: [vertex('old')] }]);
});

test('independent edge groups sharing an endpoint have a total order', () => {
  const writes: ReconciliationWrite[] = [{ operation: 'add', edge: edge('same', 'b') }, { operation: 'add', edge: edge('same', 'a') }];
  expect(batches(writes, contract('many'))).toEqual(batches([...writes].reverse(), contract('many')));
});

for (const bound of ['many', 'optional'] as const) test(`${bound} edges do not merge new endpoint groups at the batch boundary`, () => {
  const writes = [...Array.from({ length: 499 }, (_, i) => add(String(i).padStart(3, '0'))), add('z-a'), add('z-b'), { operation: 'add', edge: edge('z-a', 'z-b') } as ReconciliationWrite];
  const result = batches(writes, contract(bound));
  expect(result).toEqual([
    { vertices: writes.slice(0, 500).map(write => write.vertex!) },
    { vertices: [vertex('z-b')], edges: [edge('z-a', 'z-b')] },
  ]);
});

for (const bound of ['many', 'optional'] as const) test(`600 new vertices with ${bound} links stay within the fact limit`, () => {
  const ids = Array.from({ length: 600 }, (_, i) => String(i).padStart(3, '0'));
  const result = batches([...ids.map(add), ...ids.slice(1).map((id, i): ReconciliationWrite => ({ operation: 'add', edge: edge(ids[i]!, id) }))], contract(bound));
  expect(result.map(batch => (batch.vertices?.length ?? 0) + (batch.edges?.length ?? 0))).toEqual([500, 500, 199]);
  expect(result.slice(0, 2).flatMap(batch => batch.vertices ?? [])).toHaveLength(600);
  expect(result[0]!.edges).toBeUndefined();
  expect(result[1]!.vertices).toHaveLength(100);
  expect(result[1]!.edges).toHaveLength(400);
  expect(result[2]!.edges).toHaveLength(199);
});

test('ordering 5000 retirements indexes children instead of canonicalizing every pair', () => {
  let canonicalKeyReads = 0;
  // Canonical reads enumerable key fields; count those reads, including parent references.
  const counted = (id: string): EntityRef => ({ kind: 'item', key: { get id() { canonicalKeyReads++; return id; } } });
  const parent = counted('p');
  const children = Array.from({ length: 4999 }, (_, i) => ({ ...counted(String(i)), keyEdges: { p: parent } }));
  const result = batches([parent, ...children].map(vertex => ({ operation: 'remove', vertex })));
  expect(result).toHaveLength(1);
  expect(result[0]!.removals).toHaveLength(5000);
  expect(result[0]!.removals!.at(-1)).toEqual(parent);
  expect(canonicalKeyReads).toBeLessThan(500_000);
}, 120_000);

/**
 * The final variant is measured as it is SENT (ALX-2107): each group's canonical key, its body and the revision terms
 * the read that decided it recorded, inside the request that carries them. The terms are half the wire and arrive
 * after the group is formed, so a packer that measured only the body let an oversized request through.
 */
const precondition = (id: string) => ({ subject: { sort: 'vertex' as const, kind: 'item', key: { id } }, recordedSequence: '1' });
const decided = (group: ReconciliationGroup) => {
  const removals = (group.operation.removals ?? []) as readonly { readonly key: Record<string, string | number | boolean> }[];
  const preconditions = removals.flatMap(removal => [precondition(String(removal.key['id']))]);
  // The host records each group under a digest of its body and terms, never under the identity itself.
  const key = `group-${createHash('sha256').update(JSON.stringify({ operation: group.operation, preconditions })).digest('hex')}`;
  return { key, operation: group.operation, ...(preconditions.length === 0 ? {} : { preconditions }) };
};
const decide = (group: ReconciliationGroup) => decided(group);

test('a group whose terms push its own request past the packing target travels alone, terms included', () => {
  // 275 KiB of key in the body and the same subject in its terms: 550 KiB with its request, past the 512 KiB target but
  // inside the message the host reads. The group is neither split nor glued to its neighbour; the request it forms is
  // weighed whole — id, unit, key, body and terms — before it is written (ALX-2170).
  const id = 'x'.repeat(275 * 1024);
  const writes: ReconciliationWrite[] = [{ operation: 'remove', vertex: vertex(id) }, { operation: 'remove', vertex: vertex('small') }];
  const result = [...reconciliationGroupBatches(writes, contract(), unit, (group) => ({ key: `group-${createHash('sha256').update(JSON.stringify(group.operation)).digest('hex')}`, operation: group.operation, preconditions: [precondition(String((group.operation.removals ?? [])[0]!.key['id']))] }))];
  expect(result).toHaveLength(2);
  expect(result.map(batch => batch.length)).toEqual([1, 1]);
  const wide = result.find(batch => JSON.stringify(batch[0]!.operation).includes(id))!;
  expect(Buffer.byteLength(JSON.stringify(wide[0]))).toBeGreaterThan(512 * 1024);
});

test('groups are packed on the whole request, terms included, and split when they no longer fit', () => {
  const wide = (name: string): ReconciliationWrite => ({ operation: 'remove', vertex: { kind: 'item', key: { id: `${name}-${'y'.repeat(200 * 1024)}` } } });
  const writes = [wide('a'), wide('b')];
  const result = [...reconciliationGroupBatches(writes, contract(), unit, decide)];
  // Each group is about 400 KiB with its terms: one request holds neither pair, and neither group is ever split.
  expect(result).toHaveLength(2);
  expect(result.map(batch => batch.length)).toEqual([1, 1]);
  for (const batch of result) expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThan(420 * 1024);
});

/**
 * A group is deferred only by the typed blockers of its own retirements, so a run of adjacent groups that retire nothing
 * can never answer `deferred`. The final variant therefore hands them over as ONE group, which the writer admits and
 * applies in one call under the write lock instead of one call per group (ALX-2108, the cost #415 carried into every
 * clean fill: 2,603 facts, 2,603 admissions).
 */
test('adjacent groups that retire nothing travel as one whole group', () => {
  const result = [...reconciliationGroupBatches([add('a'), add('b'), add('c')], contract(), unit, decide)];
  expect(result).toHaveLength(1);
  expect(result[0]).toHaveLength(1);
  expect(result[0]![0]!.operation).toEqual({ vertices: [vertex('a'), vertex('b'), vertex('c')] });
  // The key is the digest of what is sent: the merged body with the terms its own subjects state.
  expect(result[0]![0]!.key).toBe(`group-${createHash('sha256').update(JSON.stringify({ operation: { vertices: [vertex('a'), vertex('b'), vertex('c')] }, preconditions: [] })).digest('hex')}`);
});

test('a group that retires a vertex is never merged, and the run beside it still travels whole', () => {
  const result = [...reconciliationGroupBatches([add('a'), add('b'), { operation: 'remove', vertex: vertex('gone') }, add('c'), add('d')], contract(), unit)];
  expect(result).toHaveLength(1);
  // Phases order the additions before the retirement, and the retirement stands alone: only its own removals are classified.
  expect(result[0]!.map(group => group.operation)).toEqual([{ vertices: [vertex('a'), vertex('b'), vertex('c'), vertex('d')] }, { removals: [vertex('gone')] }]);
});

test('the merged group keeps the fact bound, so 600 facts still travel in two requests', () => {
  const result = [...reconciliationGroupBatches(Array.from({ length: 600 }, (_, index) => add(String(index).padStart(3, '0'))), contract(), unit)];
  expect(result.map(batch => (batch[0]!.operation.vertices ?? []).length)).toEqual([500, 100]);
});

test('evidence.source support edge stays in the same batch as its citing vertex even with competing edges', () => {
  const supportContract = {
    vertices: [
      { kind: 'code.file', meaning: 'file', key: ['path'], fields: [{ name: 'lines', type: 'integer' as const, meaning: 'line count', example: 1, required: true }] },
      { kind: 'code.blob', meaning: 'blob', key: ['digest'], fields: [{ name: 'content', type: 'text' as const, meaning: 'blob content', example: 'x', required: true }] },
    ],
    edges: [
      { kind: 'code.blob-about', meaning: 'blob about file', from: ['code.blob'], to: ['code.file'], cardinality: { from: 'many' as const, to: 'many' as const }, labels: { en: { out: 'about', in: 'supported by' }, ru: { out: 'о', in: 'подтверждается' } }, fields: [] },
      { kind: 'code.other-link', meaning: 'unrelated same-direction edge', from: ['code.blob'], to: ['code.file'], cardinality: { from: 'many' as const, to: 'many' as const }, labels: { en: { out: 'other', in: 'other' }, ru: { out: 'другое', in: 'другое' } }, fields: [] },
      { kind: 'code.reverse-link', meaning: 'unrelated reverse-direction edge', from: ['code.file'], to: ['code.blob'], cardinality: { from: 'many' as const, to: 'many' as const }, labels: { en: { out: 'rev', in: 'rev' }, ru: { out: 'обр', in: 'обр' } }, fields: [] },
    ],
  };
  const writes: ReconciliationWrite[] = [];
  for (let i = 0; i < 300; i++) {
    const file = { kind: 'code.file', key: { path: `src/file_${String(i).padStart(4, '0')}.ts` } };
    const blob = { kind: 'code.blob', key: { digest: String(i).padStart(64, 'a') } };
    writes.push({ operation: 'add', vertex: { ...blob, values: { content: 'x'.repeat(200) } } });
    writes.push({ operation: 'add', vertex: { ...file, values: { lines: 10 }, evidence: { target: blob, source: file } } });
    // Emit support edge first, followed by competing same-direction and reverse edges between the exact same endpoints.
    writes.push({ operation: 'add', edge: { kind: 'code.blob-about', from: blob, to: file } });
    writes.push({ operation: 'add', edge: { kind: 'code.other-link', from: blob, to: file } });
    writes.push({ operation: 'add', edge: { kind: 'code.reverse-link', from: file, to: blob } });
  }
  let totalFiles = 0;
  const batches = [...reconciliationBatches(
    writes,
    supportContract,
    { unitId: 'disk:code.file', kind: 'code.file', key: {}, inputs: {} },
    undefined,
    { kind: 'code.blob', edgeKind: 'code.blob-about', direction: 'from' },
  )];
  expect(batches.length).toBeGreaterThan(1);
  for (const batch of batches) {
    const sameBatchAbout = new Set<string>();
    for (const edge of batch.edges ?? []) {
      if (edge.kind === 'code.blob-about') sameBatchAbout.add(String(edge.to.key['path']));
    }
    for (const vertex of batch.vertices ?? []) {
      if (vertex.kind === 'code.file') {
        totalFiles++;
        expect(sameBatchAbout.has(String(vertex.key['path']))).toBe(true);
      }
    }
  }
  expect(totalFiles).toBe(300);

  // Also verify direction: 'to' (support edge points from source to target) ignores reverse competing edges.
  const reverseBatches = [...reconciliationBatches(
    writes,
    supportContract,
    { unitId: 'disk:code.file', kind: 'code.file', key: {}, inputs: {} },
    undefined,
    { kind: 'code.blob', edgeKind: 'code.reverse-link', direction: 'to' },
  )];
  expect(reverseBatches.length).toBeGreaterThan(1);
  let reverseFiles = 0;
  for (const batch of reverseBatches) {
    const sameBatchReverse = new Set<string>();
    for (const edge of batch.edges ?? []) {
      if (edge.kind === 'code.reverse-link') sameBatchReverse.add(String(edge.from.key['path']));
    }
    for (const vertex of batch.vertices ?? []) {
      if (vertex.kind === 'code.file') {
        reverseFiles++;
        expect(sameBatchReverse.has(String(vertex.key['path']))).toBe(true);
      }
    }
  }
  expect(reverseFiles).toBe(300);
});
