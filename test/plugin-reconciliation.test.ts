import { describe, expect, test } from 'bun:test';
import { batchPreconditions, reconcileFacts, type EdgeResult, type KeyValues, type SubjectRevision, type VertexResult } from '../src/plugin-sdk.js';

const scope = { repository: 'fixture', commit: 'current', parent: { kind: 'code.repository', key: { name: 'fixture' } } };
const vertex = (name: string, value: unknown): VertexResult => ({ kind: 'item', key: { name }, keyEdges: { repository: { kind: 'code.repository', key: { name: 'fixture' } } }, values: { value }, evidence: { target: { kind: 'blob', key: { digest: 'retained' } } } });
const edge = (name: string, value: unknown): EdgeResult => ({ kind: 'link', from: { kind: 'item', key: { name }, keyEdges: { repository: scope.parent } }, to: { kind: 'item', key: { name: 'target' }, keyEdges: { repository: scope.parent } }, values: { value }, evidence: { target: { kind: 'blob', key: { digest: 'retained' } } } });

describe('shared plugin reconciliation (0039 items 18 and 26)', () => {
  test('emits exactly add, change and removal, without changing retained evidence', () => {
    const writes = reconcileFacts({ vertices: [vertex('added', 1), vertex('changed', 2), vertex('same', 1)], end: { state: 'complete' } },
      { vertices: [vertex('removed', 1), vertex('changed', 1), vertex('same', 1)], edges: [] }, scope);
    expect(writes.map(({ operation, vertex }) => [operation, vertex?.key['name']])).toEqual([['add', 'added'], ['update', 'changed'], ['remove', 'removed']]);
    expect(writes.every(({ evidence }) => evidence?.target.key['digest'] === 'retained' && evidence.commit === undefined)).toBe(true);
  });

  test('edges reconcile all three differences, preserving discriminator identity', () => {
    const writes = reconcileFacts({ edges: [edge('added', 1), edge('changed', 2), edge('same', 1)], end: { state: 'complete' } },
      { vertices: [], edges: [edge('removed', 1), edge('changed', 1), edge('same', 1)] }, scope);
    expect(writes.map(({ operation }) => operation)).toEqual(['add', 'update', 'remove']);
    const changedIdentity = reconcileFacts({ edges: [{ ...edge('same', 1), discriminator: 'new' }], end: { state: 'complete' } }, { vertices: [], edges: [edge('same', 1)] }, scope);
    expect(changedIdentity.map(({ operation }) => operation)).toEqual(['add', 'remove']);
  });

  test('partial or problematic reads never delete unseen facts', () => {
    for (const result of [
      { vertices: [vertex('added', 1)], end: { state: 'partial' as const, cause: '/fixture/unreadable.ts:1: denied' } },
      { vertices: [vertex('added', 1)], problems: [{ path: '/fixture/unreadable.ts', line: 1, message: 'denied' }], end: { state: 'complete' as const } },
    ]) {
      expect(reconcileFacts(result, { vertices: [vertex('removed', 1)], edges: [edge('removed', 1)] }, scope).map(({ operation }) => operation)).toEqual(['add']);
    }
  });

  test('canonical values ignore object order and evidence-only changes, not ordered arrays or nested nulls', () => {
    const previous = { ...vertex('same', { a: 1, b: [1, 2], c: null }), evidence: { target: { kind: 'blob', key: { digest: 'old' } }, digest: 'old' } };
    const same = { ...vertex('same', { c: null, b: [1, 2], a: 1 }), evidence: { target: { kind: 'blob', key: { digest: 'current' } }, digest: 'current' } };
    expect(reconcileFacts({ vertices: [same], end: { state: 'complete' } }, { vertices: [previous], edges: [] }, scope)).toEqual([]);
    expect(reconcileFacts({ vertices: [vertex('same', { a: 1, b: [2, 1] })], end: { state: 'complete' } }, { vertices: [previous], edges: [] }, scope)[0]?.operation).toBe('update');
    expect(reconcileFacts({ vertices: [{ ...vertex('same', null), values: {} }], end: { state: 'complete' } }, { vertices: [vertex('same', null)], edges: [] }, scope).map(write => write.operation)).toEqual(['update']);
  });

  test('removal retains the immutable historical target and locator', () => {
    const removed = { ...vertex('removed', 1), evidence: { target: { kind: 'blob', key: { digest: 'old' } }, commit: 'old', path: 'src/removed.ts', lineStart: 3, lineEnd: 5 } };
    const source = { end: { state: 'complete' as const } };
    expect(reconcileFacts(source, { vertices: [removed], edges: [] }, scope)[0]?.evidence).toEqual({ target: { kind: 'blob', key: { digest: 'old' } }, commit: 'old', path: 'src/removed.ts', lineStart: 3, lineEnd: 5 });
    expect(reconcileFacts(source, { vertices: [removed], edges: [] }, {})[0]?.evidence).toEqual({ target: { kind: 'blob', key: { digest: 'old' } }, commit: 'old', path: 'src/removed.ts', lineStart: 3, lineEnd: 5 });
  });


  test('desired foreign parents are refused while existing foreign facts remain untouched', () => {
    const foreign = { ...vertex('foreign', 1), keyEdges: { repository: { kind: 'code.repository', key: { name: 'other' } } } };
    expect(() => reconcileFacts({ vertices: [foreign], end: { state: 'complete' } }, { vertices: [], edges: [] }, scope)).toThrow();
    expect(reconcileFacts({ end: { state: 'complete' } }, { vertices: [foreign], edges: [] }, scope)).toEqual([]);
  });

  test('nested parent roles match structurally without depending on object field order', () => {
    const nested = { ...vertex('nested', 1), keyEdges: { directory: { kind: 'directory', key: { path: 'src' }, keyEdges: { owner: { key: { name: 'fixture' }, kind: 'code.repository' } } } } };
    const writes = reconcileFacts({ vertices: [nested], end: { state: 'complete' } }, { vertices: [], edges: [] }, scope);
    expect(writes.map(write => write.operation)).toEqual(['add']);
    expect(writes[0]?.vertex).toEqual(nested);
  });

  test('withdrawn evidence tracks exact target/source pairs without forcing rewrites on still-supported sources', () => {
    const repoA = { kind: 'code.repository', key: { name: 'A' } };
    const repoB = { kind: 'code.repository', key: { name: 'B' } };
    const srcA = { kind: 'code.file', key: { path: 'README.md' }, keyEdges: { 'code.file-repository': repoA } };
    const srcB = { kind: 'code.file', key: { path: 'README.md' }, keyEdges: { 'code.file-repository': repoB } };
    const blobX = { kind: 'code.blob', key: { digest: 'x'.repeat(64) } };
    const blobY = { kind: 'code.blob', key: { digest: 'y'.repeat(64) } };
    const blobZ = { kind: 'code.blob', key: { digest: 'z'.repeat(64) } };
    const itemA = { kind: 'doc.item', key: { id: 'from-A' }, values: { summary: 'same' } };
    const itemB = { kind: 'doc.item', key: { id: 'from-B' }, values: { summary: 'same' } };
    const legacy = { kind: 'doc.item', key: { id: 'legacy' }, values: { summary: 'same' } };
    const immutable = new Set(['code.blob']);

    // External withdrawal on (blobX, srcA) + legacy unbound blobX must NOT rewrite bound (blobX, srcB) -> (blobY, srcB).
    const writes = reconcileFacts(
      {
        vertices: [
          { ...itemA, evidence: { target: blobZ, source: srcA } },
          { ...itemB, evidence: { target: blobY, source: srcB } },
          { ...legacy, evidence: { target: blobY } },
        ],
        end: { state: 'complete' },
      },
      {
        vertices: [
          { ...itemA, evidence: { target: blobX, source: srcA } },
          { ...itemB, evidence: { target: blobX, source: srcB } },
          { ...legacy, evidence: { target: blobX } },
        ],
        edges: [],
        withdrawnEvidenceTargets: [{ target: blobX, source: srcA }, blobX] as never,
      },
      {},
      undefined,
      immutable,
    );
    expect(writes.map(w => w.vertex?.key['id'])).toEqual(['from-A', 'legacy']);

    // In-turn removed edge (blobX -> srcA) while keeping (blobX -> srcB) must also only rewrite A, not B.
    const edgeWrites = reconcileFacts(
      {
        vertices: [
          { ...itemA, evidence: { target: blobZ, source: srcA } },
          { ...itemB, evidence: { target: blobY, source: srcB } },
        ],
        edges: [
          { kind: 'code.blob-about', from: blobX, to: srcB, values: {} },
        ],
        end: { state: 'complete' },
      },
      {
        vertices: [
          { ...itemA, evidence: { target: blobX, source: srcA } },
          { ...itemB, evidence: { target: blobX, source: srcB } },
        ],
        edges: [
          { kind: 'code.blob-about', from: blobX, to: srcA, values: {} },
          { kind: 'code.blob-about', from: blobX, to: srcB, values: {} },
        ],
      },
      {},
      undefined,
      immutable,
    );
    expect(edgeWrites.some(w => w.vertex?.key['id'] === 'from-A' && w.operation === 'update')).toBe(true);
    expect(edgeWrites.some(w => w.vertex?.key['id'] === 'from-B')).toBe(false);
  });

  test('duplicate identities fail rather than silently shrinking the source', () => {
    expect(() => reconcileFacts({ vertices: [vertex('same', 1), vertex('same', 2)], end: { state: 'complete' } }, { vertices: [], edges: [] }, scope)).toThrow('duplicate vertex identity');
  });
});

describe('reconcile batch preconditions (0039 item 24)', () => {
  const probe = (id: string): VertexResult => ({ kind: 'item', key: { id } });
  const support = (id: string): VertexResult => ({ kind: 'support', key: { id } });
  const link = (from: string, to: string, discriminator?: string): EdgeResult => ({ kind: 'link', from: { kind: 'item', key: { id: from } }, to: { kind: 'item', key: { id: to } }, ...(discriminator === undefined ? {} : { discriminator }) });
  /** What one read answered: its positions, and what it covered — every key of the kind unless it names keys. */
  const read = (revisions: readonly SubjectRevision[] = [], keys?: readonly KeyValues[], edges: readonly string[] = ['link']) => ({
    revisions,
    coverage: { vertices: { kind: 'item', ...(keys === undefined ? {} : { keys }) }, edges },
  });
  const held = (id: string) => ({ subject: { sort: 'vertex' as const, kind: 'item', key: { id } }, recordedSequence: '11' });

  test('names the read sequence of every touched subject of the unit kind and of every touched edge', () => {
    const revisions = [held('held'), { subject: { sort: 'edge' as const, kind: 'link', from: { kind: 'item', key: { id: 'held' } }, to: { kind: 'item', key: { id: 'added' } } }, recordedSequence: '12' }];
    expect(batchPreconditions({ vertices: [probe('held'), probe('added'), support('supported')], edges: [link('held', 'added')], removals: [probe('retired')] }, 'item', read(revisions))).toEqual([
      { subject: { sort: 'edge', kind: 'link', from: { kind: 'item', key: { id: 'held' } }, to: { kind: 'item', key: { id: 'added' } } }, recordedSequence: '12' },
      { subject: { sort: 'vertex', kind: 'item', key: { id: 'added' } } },
      { subject: { sort: 'vertex', kind: 'item', key: { id: 'held' } }, recordedSequence: '11' },
      { subject: { sort: 'vertex', kind: 'item', key: { id: 'retired' } } },
    ]);
  });

  test('an unreported subject inside the coverage states its absence, and one outside it carries no claim', () => {
    // No keys: the read covered every key of the unit kind, so an unreported subject of it was never asserted.
    expect(batchPreconditions({ removals: [probe('retired')] }, 'item', read())).toEqual([{ subject: { sort: 'vertex', kind: 'item', key: { id: 'retired' } } }]);
    // The read answered one support kind only, so another support kind carries no claim.
    expect(batchPreconditions({ vertices: [support('supported')] }, 'item', read([held('held')]))).toEqual([]);
    // Keys narrow the vertices the read covered: a support of the unit kind outside them, unnamed by the answer, is a
    // subject the read did not cover. An edge of a kind the read did not answer is the same.
    const narrow = read([], [{ id: 'held' }, { id: 'added' }], ['link']);
    expect(batchPreconditions({
      vertices: [probe('held'), probe('added'), probe('neighbour')],
      edges: [link('held', 'added'), { kind: 'other', from: { kind: 'item', key: { id: 'held' } }, to: { kind: 'item', key: { id: 'added' } } }],
    }, 'item', narrow)).toEqual([
      { subject: { sort: 'edge', kind: 'link', from: { kind: 'item', key: { id: 'held' } }, to: { kind: 'item', key: { id: 'added' } } } },
      { subject: { sort: 'vertex', kind: 'item', key: { id: 'added' } } },
      { subject: { sort: 'vertex', kind: 'item', key: { id: 'held' } } },
    ]);
  });

  test('a position the answer names is used wherever it stands, covered by a key or not', () => {
    const named = read([{ subject: { sort: 'vertex', kind: 'item', key: { id: 'neighbour' } }, recordedSequence: '5' }], [{ id: 'held' }]);
    expect(batchPreconditions({ vertices: [probe('neighbour')] }, 'item', named)).toEqual([
      { subject: { sort: 'vertex', kind: 'item', key: { id: 'neighbour' } }, recordedSequence: '5' },
    ]);
  });

  test('an answer that names no coverage claims no absence, and still uses the positions it names', () => {
    expect(batchPreconditions({ vertices: [probe('added')] }, 'item', {})).toEqual([]);
    expect(batchPreconditions({ vertices: [probe('held')] }, 'item', { revisions: [held('held')] })).toEqual([held('held')]);
  });

  test('a repeated subject and an empty discriminator name one subject, never two conditions', () => {
    const subject = { sort: 'edge' as const, kind: 'link', from: { kind: 'item', key: { id: 'a' } }, to: { kind: 'item', key: { id: 'b' } } };
    expect(batchPreconditions({ edges: [link('a', 'b', ''), { ...link('a', 'b'), discriminator: '' }] }, 'item', read([{ subject, recordedSequence: '4' }]))).toEqual([{ subject, recordedSequence: '4' }]);
  });
});
