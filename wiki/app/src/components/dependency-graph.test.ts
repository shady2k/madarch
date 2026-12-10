/**
 * The catalogue's dependency pictures (ALX-3148, item 3): the graph holds the product's kinds only — the engine's own
 * `system.*` kinds and every edge they carry are left out in this projection — and a node is named by the kind's own words,
 * the label the answer carries in the reader's language, with the raw key only as the last resort.
 */
import { expect, test } from 'bun:test';
import { describeGraph, focusedGraph, catalogueAreas, type DependenciesAnswer } from './dependency-graph.js';

const kind = (id: string, name: string, label: string, derivesFrom: { id: string; name: string; label: string }[] = [], area = 'code'): NonNullable<DependenciesAnswer['kinds']>[number] =>
  ({ id, name, label, area, derivesFrom });

const answer: DependenciesAnswer = {
  kinds: [
    kind('k-db', 'data.database', 'База данных'),
    kind('k-table', 'data.table', 'Таблица', [{ id: 'k-db', name: 'data.database', label: 'База данных' }]),
    kind('k-product', 'system.product', 'system.product', [], 'system'),
    kind('k-problem', 'system.problem', 'system.problem', [{ id: 'k-product', name: 'system.product', label: 'system.product' }], 'system'),
    // A product kind that needs an engine kind filled first: the edge goes with the node it names.
    kind('k-run', 'fill.run', 'Запуск заполнения', [
      { id: 'k-db', name: 'data.database', label: 'База данных' },
      { id: 'k-product', name: 'system.product', label: 'system.product' },
    ]),
  ],
};

test('the dependency graph holds the product\'s kinds only, and every edge of an engine kind goes with it (ALX-3148, item 3)', () => {
  const areas = catalogueAreas(answer);
  const graphs = [...areas.values()].flat();
  const names = graphs.flatMap((graph) => graph.nodes.map((node) => node.name));
  const ids = graphs.flatMap((graph) => graph.nodes.map((node) => node.id));
  const edges = graphs.flatMap((graph) => graph.edges);
  expect(names.some((name) => name.startsWith('system.'))).toBe(false);
  expect(ids).not.toContain('k-product');
  expect(ids).not.toContain('k-problem');
  // A product kind that names an engine kind keeps its own edges only.
  expect(edges).toContainEqual(['k-db', 'k-run']);
  expect(edges.some(([from, to]) => from === 'k-product' || to === 'k-product')).toBe(false);
  // The engine's own area names no group at all: a picture with nothing of the product in it is no area of the page.
  expect([...areas.keys()]).toEqual(['code']);
});

test('a node is named by the kind\'s own words, the label of the answer, never by its raw key (ALX-3148, item 3)', () => {
  const graph = [...catalogueAreas(answer).values()].flat()[0]!;
  const { source } = describeGraph(graph);
  expect(source).toContain('База данных');
  expect(source).toContain('Запуск заполнения');
  expect(source).not.toContain('data.database');
  expect(source).not.toContain('fill.run');
});

test('the focused graph of one kind leaves the engine\'s kinds out beside it too (ALX-3148, item 3)', () => {
  const focused = focusedGraph({
    name: 'fill.run', label: 'Запуск заполнения',
    derivesFrom: { edges: [
      { node: { id: 'k-db', name: 'data.database', label: 'База данных' } },
      { node: { id: 'k-product', name: 'system.product', label: 'system.product' } },
    ] },
    derivedBy: { edges: [{ node: { id: 'k-problem', name: 'system.problem', label: 'system.problem' } }] },
  });
  expect(focused.nodes.map((node) => node.name)).toEqual(['data.database', 'fill.run']);
  // The kind this graph is focused on carries no id of its own in the answer: the raw name stands for it, as it did before.
  expect(focused.edges).toEqual([['k-db', 'fill.run']]);
  expect(describeGraph(focused).source).toContain('База данных');
});
