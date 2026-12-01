/**
 * The depth-1 diagram's budget (the owner's words, 2026-11-14): the neighbourhood is read and counted in one statement,
 * folded before anything is laid out, and laid out in a process of its own. The fixture here is the shape a folder of
 * 1 324 children has: the folder, its parent, 34 child folders and 1 290 files, all but the parent folded into one node
 * per group. What the fold produces is a value the blocking suite checks; what the fold and the layout cost is a
 * wall-clock claim, and that case runs only when performance measurements are enabled.
 */
import { expect, test } from 'bun:test';
import { diagramGraphOf, likec4PictureOf, type DiagramGraph } from '../src/render/diagram.js';
import type { DiagramNeighbourhood } from '../src/graph/graphql-read.js';

const entity = (uid: string, kind: string, label: string): never => ({ nodeId: uid, uid, kind, key: { path: label }, typeName: 'X', lang: 'ru' } as never);

/** The folder, its parent and two groups above the fold: what the read answers for a folder of 1 324 children. */
function folderHood(): DiagramNeighbourhood {
  const root = entity('1', 'code.directory', 'catalog');
  const parent = entity('2', 'code.directory', 'catalog');
  return {
    entity: root,
    nodes: new Map([['1', root], ['2', parent]]),
    links: [],
    labels: new Map([['1', 'catalog'], ['2', 'catalog']]),
    groups: [
      { relation: 'code.contains', label: 'содержится в', side: 'in', kind: 'code.directory', total: 1, nodes: ['2'] },
      { relation: 'code.contains', label: 'содержит', side: 'out', kind: 'code.directory', total: 34, nodes: [] },
      { relation: 'code.contains', label: 'содержит', side: 'out', kind: 'code.file', total: 1290, nodes: [] },
    ],
    kindWords: new Map([['code.directory', 'Папки'], ['code.file', 'Файлы']]),
    kindPages: new Map([['code.file', '/e/catalogue/x'], ['code.directory', '/e/catalogue/y']]),
    truncated: true,
  };
}

test('a folder of 1 324 children folds to four nodes', () => {
  const graph = diagramGraphOf(folderHood(), 1, 12);
  expect(graph.nodes.map((node) => node.label)).toEqual(['catalog', 'catalog', 'Папки · 34', 'Файлы · 1290'].sort());
  expect(graph.nodes).toHaveLength(4);
  expect(graph.nodes.filter((node) => node.count !== undefined).map(({ label, count, href }) => ({ label, count, href })))
    .toEqual(expect.arrayContaining([
      { label: 'Папки · 34', count: 34, href: '/e/catalogue/y' },
      { label: 'Файлы · 1290', count: 1290, href: '/e/catalogue/x' },
    ]));
});

// Runner-bound measurement, not a deterministic correctness check. Both limits originated in 105a9f597;
// a hosted runner measured 403.56 ms in run 46076856429, so even that shape can exceed the budget.
test.skipIf(process.env['MADARCH_SKIP_PERF'] === '1')('the fold and layout of a folder of 1 324 children fit the 5 ms and 400 ms budget', async () => {
  const hood = folderHood();
  const started = performance.now();
  const graph = diagramGraphOf(hood, 1, 12);
  const folded = performance.now() - started;
  // The layout engine's own cost, measured warm: the first call reads its module graph.
  await likec4PictureOf(graph as DiagramGraph);
  const laid = performance.now();
  await likec4PictureOf(graph as DiagramGraph);
  const layout = performance.now() - laid;
  console.log(`diagram budget: fold ${folded.toFixed(1)} ms, layout ${layout.toFixed(0)} ms, nodes ${String(graph.nodes.length)}`);
  expect(folded).toBeLessThan(5);
  expect(folded + layout).toBeLessThan(400);
}, 120_000);
