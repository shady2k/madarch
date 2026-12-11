/**
 * The union `search_entities` builds (ADR 0042, "Read gate"; review item 2 of ALX-3285): one row per UID with the better
 * match, one order over both sources, and a `total` counted before any page. The cases here are the union's own rules —
 * the graph's statement and the index's are exercised against real stores elsewhere.
 */
import { expect, test } from 'bun:test';
import { searchUnion, type SearchUnionRow } from '../src/graph/shared-read-data.js';
import type { PinnedTextReadAnswer } from '../src/knowledge/pinned-text-read.js';

const graphRow = (uid: string, kind: string, rank: number, label = uid): SearchUnionRow => ({
  rank, kind, uid, row: { ref: { uid }, kind, label, match: { field: 'name', preview: label } },
});

const sourceMatch = (uid: string, path: string) => ({ uid, path, lineStart: 1, lineEnd: 1, preview: path });

const text = (matches: readonly { uid: string; path: string }[], total: number, coverage: PinnedTextReadAnswer['coverage'] = 'complete'): PinnedTextReadAnswer => ({
  coverage, excludedReasons: [], total, matches: matches.map(match => ({ ...match, lineStart: 1, lineEnd: 1, preview: match.path })),
});

const input = (graph: readonly SearchUnionRow[], graphTotal: number, answer?: PinnedTextReadAnswer) => ({
  graph, graphTotal, text: answer, query: 'beta', fileKind: 'code.file', fileSelector: 'source',
});

test('the better match of one UID is kept, and the graph wins a tie', () => {
  // The graph found the file's body (rank 4); the index found its path exactly (rank 0): the path match is the row.
  const better = searchUnion(input([graphRow('u1', 'code.file', 4, 'src/beta.ts')], 1, text([sourceMatch('u1', 'beta')], 1)));
  expect(better.rows.map(row => [row.uid, row.rank])).toEqual([['u1', 0]]);
  expect(better.total).toBe(1);
  // The same rank from both sides keeps the graph's provenance.
  const tie = searchUnion(input([graphRow('u1', 'code.file', 0, 'beta')], 1, text([sourceMatch('u1', 'beta')], 1)));
  expect(tie.rows.map(row => [row.uid, (row.row as { match: { field: string } }).match.field])).toEqual([['u1', 'name']]);
});

test('the union is ordered by rank, kind and UID, and total counts it before any page', () => {
  const union = searchUnion(input(
    [graphRow('u3', 'code.term', 2), graphRow('u1', 'code.file', 4)],
    2,
    // An exact path first, then a prefix of it, then the graph's own ranks in between: `code.file` sorts before `code.term`.
    text([sourceMatch('u2', 'beta2.md'), sourceMatch('u4', 'beta')], 2),
  ));
  expect(union.rows.map(row => row.uid)).toEqual(['u4', 'u2', 'u3', 'u1']);
  expect(union.total).toBe(4);
});

test('a source the read bound could not cover is not merged: the graph keeps its exact answer', () => {
  const truncated = searchUnion(input([graphRow('u1', 'code.file', 4)], 1, text([sourceMatch('u2', 'beta.md')], 9)));
  expect(truncated.rows.map(row => row.uid)).toEqual(['u1']);
  expect(truncated.total).toBe(1);
  expect(truncated.coverage).toEqual({ graph: 'complete', sourceText: 'unavailable', excludedReasons: ['PINNED_TEXT_QUERY_UNINDEXABLE'] });
});

test('a graph the bound could not cover is partial, and its own count is the total', () => {
  const truncated = searchUnion(input([graphRow('u1', 'code.file', 4)], 9));
  expect(truncated.coverage).toMatchObject({ graph: 'partial', sourceText: 'unavailable' });
  expect(truncated.total).toBe(9);
});

test('the source coverage and its reasons pass through untouched when the union is exact', () => {
  const union = searchUnion(input([graphRow('u1', 'code.file', 4)], 1, {
    ...text([sourceMatch('u2', 'beta.md')], 1, 'partial'), excludedReasons: ['PINNED_TEXT_OVER_LIMIT'],
  }));
  expect(union.coverage).toEqual({ graph: 'complete', sourceText: 'partial', excludedReasons: ['PINNED_TEXT_OVER_LIMIT'] });
  expect(union.total).toBe(2);
});
