import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { extract, planOutput } from '../plugins/glossary/main.js';
import type { EntityRef, ExtractContext } from '../src/plugin-sdk.js';
import { canonicalJson } from '../src/model/canonical.js';
import { edgeInPartitionRange } from '../src/plugin/results.js';
import { lineStartsOf, usageMatcher } from '../plugins/glossary/usages.js';

/** Usage rows in code point order of their repository and path, then their line: the order the plugin's scan answers in. */
function byCodePointPlace(left: { repository: string; path: string; lineStart: number }, right: { repository: string; path: string; lineStart: number }): number {
  const order = (one: string, other: string): number => one < other ? -1 : one > other ? 1 : 0;
  return order(left.repository, right.repository) || order(left.path, right.path) || left.lineStart - right.lineStart;
}

test('glossary mentions keep line counts, Unicode boundaries and definition exclusions', () => {
  const term = { name: 'Graph', synonyms: ['graph contract', 'across\nlines'], code: ['GraphReader'] };
  const source = (path: string, text: string, definitions: { lineStart: number; lineEnd: number }[] = []) =>
    ({ repository: 'repo', path, text, lineStarts: lineStartsOf(text), definitions });
  const files = [
    source('z.md', 'GRAPH contract, GraphReader, graph\nFrench égraph, graph2, _graph, graph$\nacross\nlines\nGRAPH\n'),
    source('a.md', 'Graph definition\nA graph contract uses GRAPH.\n', [{ lineStart: 1, lineEnd: 1 }]),
  ];
  const match = usageMatcher(term);
  expect(files.flatMap(file => [...match(file)]).sort(byCodePointPlace)).toEqual([
    { repository: 'repo', path: 'a.md', lineStart: 2, lineEnd: 2, count: 2 },
    { repository: 'repo', path: 'z.md', lineStart: 1, lineEnd: 1, count: 3 },
    { repository: 'repo', path: 'z.md', lineStart: 5, lineEnd: 5, count: 1 },
  ]);
});

const repository = { kind: 'code.repository', key: { name: 'fixture' } };
const unit = { kind: 'doc.term', unitId: 'glossary', key: {} };
const graphFile = (path: string) => ({
  kind: 'code.file', key: { path }, keyEdges: { 'code.file-repository': repository },
});

function glossaryContext(definitions: string[], texts: Record<string, string>) {
  const calls: string[] = [];
  const reads: string[] = [];
  const scans: number[] = [];
  const context: ExtractContext = {
    signal: new AbortController().signal,
    progress(_done, _total, note) {
      if (note === 'finding glossary usages') scans.push(reads.length);
    },
    heartbeat() {},
    facts: { async apply() { throw new Error('unexpected write'); } },
    async reconcile() { throw new Error('unexpected reconciliation'); },
    async agent() { throw new Error('unexpected agent'); },
    graph: {
      async files(pattern) {
        calls.push(pattern);
        return (pattern === '**/*' ? Object.keys(texts) : definitions).map(graphFile);
      },
      async value<T>(_kind: string, key: EntityRef['key'], field: string): Promise<T> {
        const path = String(key['path']);
        return (field === 'bytes' ? Buffer.byteLength(texts[path]!) : path) as T;
      },
      async ownFacts() { return { vertices: [], edges: [] }; },
      async removedEnds() { throw new Error('unexpected consistency read'); },
      async unevidenced() { throw new Error('unexpected consistency read'); },
    },
    async read({ blob, from, to }) {
      reads.push(blob);
      const text = texts[blob]!;
      const lines = text.split('\n');
      return { text: lines.slice((from ?? 1) - 1, to).join('\n'), binary: false, lines: lines.length, bytes: Buffer.byteLength(text) };
    },
  };
  return { context, calls, reads, scans };
}

test('a shared line includes the lower Unicode boundary and excludes the upper one', async () => {
  const { context } = glossaryContext(['glossary.md'], {
    'glossary.md': '- **Ａ** — A fullwidth letter.\n- **𐐀** — A Deseret letter.\n',
    'usage.md': 'Ａ 𐐀\nＡ 𐐀\nＡ 𐐀\n',
  });
  const makePosition = (name: string) => canonicalJson(['0000000000000002', { kind: 'doc.term', key: { name } }, graphFile('usage.md')]);
  const range = { lineOrder: true as const, start: makePosition('Ａ'), end: makePosition('𐐀') };
  const usage = { ...unit, kind: 'code.file', inputs: { keys: [{ path: 'usage.md' }] } };
  const all = await extract(usage, context);
  const subset = await extract({ ...usage, inputs: { ...usage.inputs, partitionEdgeRange: range } }, context);
  const expected = all.edges?.filter(edge => edge.from.key['name'] === 'Ａ' && edge.discriminator === '2');
  expect(expected).toHaveLength(1);
  expect(subset.edges).toEqual(expected);
  expect(all.edges?.filter(edge => edgeInPartitionRange(range, edge))).toEqual(expected);
});

test('a glossary without declarations leaves the corpus unread', async () => {
  const { context, calls, reads } = glossaryContext(['glossary.md'], {
    'glossary.md': '# Glossary\nNo definitions.\n', 'usage.md': 'Graph',
  });
  const result = await extract(unit, context);
  expect(result.vertices ?? []).toEqual([]);
  expect(calls).toEqual(['**/glossary*.md']);
  expect(reads).toEqual(['glossary.md']);
});

test('a term unit reads definitions and each usage unit scans only its own files', async () => {
  const definition = '- **Graph** — The model.\n';
  const { context, calls, reads } = glossaryContext(['glossary.md', 'glossary-notes.md'], {
    'glossary.md': definition, 'glossary-notes.md': 'A Graph mention.\n',
    'src/selected.md': 'Graph and GRAPH\n', 'src/other.md': 'Graph\n',
  });
  const term = await extract(unit, context);
  const digest = createHash('sha256').update(definition).digest('hex');
  const blob = { kind: 'code.blob', key: { digest } };
  expect(calls).toEqual(['**/glossary*.md']);
  expect(reads).toEqual(['glossary.md', 'glossary-notes.md']);
  expect(term.vertices?.find(vertex => vertex.kind === 'doc.term')?.values).toEqual({
    definition: 'The model.', synonyms: [], code: [],
  });
  expect(term.edges).toEqual([{ kind: 'code.blob-about', from: blob, to: graphFile('glossary.md') }]);

  reads.length = 0;
  const keys = ['glossary.md', 'glossary-notes.md', 'src/selected.md'].map(path => ({ path }));
  const usages = await extract({ ...unit, kind: 'code.file', inputs: { keys } }, context);
  expect(reads).toEqual(['glossary.md', 'glossary-notes.md', 'src/selected.md']);
  expect(usages.vertices).toEqual([]);
  expect(usages.edges?.map(edge => [edge.to.key['path'], edge.values?.['line_start'], edge.values?.['count'], edge.evidence?.target])).toEqual([
    ['glossary-notes.md', 1, 1, blob],
    ['src/selected.md', 1, 2, blob],
  ]);
});

test('15,000 usage lines are distributed over file partitions and leave the term compact', async () => {
  const corpus = Object.fromEntries(Array.from({ length: 150 }, (_, at) => [`src/feature-${at}.md`, `Graph ${'x'.repeat(96)}\n`.repeat(100)]));
  const { context } = glossaryContext(['glossary.md'], { 'glossary.md': '- **Graph** — The model.\n', ...corpus });
  const term = await extract(unit, context);
  const vertex = term.vertices?.find(candidate => candidate.kind === 'doc.term');
  expect(vertex?.values?.['usages']).toBeUndefined();
  expect(Buffer.byteLength(JSON.stringify(vertex))).toBeLessThan(1024);

  const definition = { ...unit, kind: 'code.file' };
  const { partitions } = await planOutput(definition, context);
  expect(partitions.length).toBe(2);
  const held = new Map<string, number>();
  for (const { keys } of partitions) {
    const usage = await extract({ ...definition, inputs: { keys } }, context);
    expect(Buffer.byteLength(JSON.stringify(usage))).toBeLessThan(8 * 1024 * 1024);
    for (const edge of usage.edges ?? []) {
      const path = String(edge.to.key['path']);
      expect(edge.values).toEqual({ line_start: Number(edge.discriminator), line_end: Number(edge.discriminator), count: 1 });
      held.set(path, (held.get(path) ?? 0) + 1);
    }
  }
  expect(held).toEqual(new Map(Object.keys(corpus).map(path => [path, 100])));
});
