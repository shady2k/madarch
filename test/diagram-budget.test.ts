/**
 * The depth-1 diagram's budget (the owner's words, 2026-11-14): the neighbourhood is read and counted in one statement,
 * folded before anything is laid out, and laid out in a process of its own. The fixture here is the shape a folder of
 * 1 324 children has: the folder, its parent, 34 child folders and 1 290 files, all but the parent folded into one node
 * per group. What the fold produces is a value the blocking suite checks; what the fold and the layout cost is a
 * wall-clock claim, and that case runs only when performance measurements are enabled.
 */
import { expect, test } from 'bun:test';
import { diagramGraphOf } from '../src/render/diagram.js';
import { folderHood } from './support/diagram-budget-fixture.js';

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
