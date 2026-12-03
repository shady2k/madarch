/**
 * The entity-relations section (madarch-47vw.18): the neutral picture a template draws — the isolated box, the cycle, the
 * link from a box to itself, two links through different rows — and the three states a reader must tell apart: laying
 * out, genuinely empty, and failed. The keyboard walks the boxes and a press opens the page the graph names, through the
 * app's own navigation.
 */
import { afterAll, beforeEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { RelationModel } from './entity-relations-model.js';
import type { RelationLayout } from './entity-relations-layout.js';
import type { SectionContext } from './types.js';

GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { i18n } = await import('../i18n.js');
const { EntityRelationsSection } = await import('./entity-relations.js');
afterAll(() => { GlobalRegistrator.unregister(); });
// The words a case reads are English whatever the file before this one left the app speaking.
beforeEach(async () => { await i18n.changeLanguage('en'); });

/** The answer a template asks: three boxes, the rows inside them, and the links between rows and boxes. */
const DATA = {
  boxes: [
    {
      node: { id: 'a', kind: 'demo.service', label: 'Alpha' },
      rows: { edges: [{ node: { id: 'a1', kind: 'demo.port', label: 'http' }, marks: ['required'], to: { edges: [{ to: 'b1' }] } }] },
    },
    {
      node: { id: 'b', kind: 'demo.service', label: 'Beta' },
      rows: { edges: [
        { node: { id: 'b1', kind: 'demo.port', label: 'grpc' }, marks: [], to: { edges: [] } },
        { node: { id: 'b2', kind: 'demo.port', label: 'events' }, marks: ['stable'], to: { edges: [] } },
      ] },
    },
    { node: { id: 'c', kind: 'demo.service', label: 'Gamma' }, rows: { edges: [] } },
  ],
  links: [
    { from: 'a', to: 'b', label: 'calls' },
    { from: 'b', to: 'b' },
    { from: 'a1', to: 'b1' },
    { from: 'b', to: 'c' },
  ],
};

const PARAMS = {
  nodesPath: 'boxes',
  nodePath: 'node',
  fieldsPath: 'rows.edges',
  fieldPath: 'node',
  fieldMarksPath: 'marks',
  fieldEdgesPath: 'to.edges',
  edgesPath: 'links',
};

const opened: string[] = [];

/**
 * The layout the section is drawn with here: one row of boxes, left to right. It is the test's, not the library's — the
 * layout library carries its own worker and is loaded by a browser, so its own placement is proven by the browser pass of
 * madarch-47vw.19; what these cases hold is the drawing, the states, what the picture counts and the keyboard.
 */
async function inARow(model: RelationModel): Promise<RelationLayout> {
  const boxes = new Map(model.nodes.map((node, at) => [node.id, { id: node.id, x: at * 240, y: 0, width: 220, height: 120 }]));
  return { boxes, width: Math.max(1, model.nodes.length * 240), height: 120 };
}

function context(data: unknown, params: Readonly<Record<string, unknown>> = PARAMS): SectionContext {
  return {
    section: { id: 'relations', component: 'entity-relations', on: 'root', replace: false, params, line: 1, alias: 's_relations' },
    data, language: 'en', base: '', busy: false, variables: {}, open: (path) => { opened.push(path); }, reload: () => undefined,
    renderSection: () => null, product: null, navigation: null, pageName: null,
  };
}

async function settle(): Promise<void> {
  // The layout library answers through a timer of its own, so each pass lets a timer run before the next microtask.
  for (let at = 0; at < 20; at += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function show(data: unknown, params?: Readonly<Record<string, unknown>>): Promise<HTMLDivElement> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(EntityRelationsSection, { context: context(data, params), layout: inARow })); });
  await settle();
  return container;
}

/** One keyboard press, as a reader makes it on the focused box. */
function press(element: Element, key: string): void {
  element.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

test('the picture says it is being laid out, then draws every box, its rows and its links', async () => {
  // The layout is held until the case releases it, so the state a reader sees first is the one under test.
  let release: () => void = () => undefined;
  const pause = new Promise<void>((resolve) => { release = resolve; });
  const delayed = async (model: RelationModel): Promise<RelationLayout> => { await pause; return await inARow(model); };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(EntityRelationsSection, { context: context(DATA), layout: delayed })); });
  expect(container.querySelector('[data-testid="entity-relations-loading"]')).not.toBeNull();
  await act(async () => { release(); });
  await settle();
  expect(container.querySelector('[data-testid="entity-relations-loading"]')).toBeNull();
  expect([...container.querySelectorAll('[data-testid="entity-relations-node"]')].map((node) => node.getAttribute('data-node'))).toEqual(['a', 'b', 'c']);
  expect([...container.querySelectorAll('[data-testid="entity-relations-row"]')].map((row) => row.getAttribute('data-row'))).toEqual(['a1', 'b1', 'b2']);
  // A box, a box-to-itself loop and two links between rows: all four are drawn.
  expect([...container.querySelectorAll('[data-testid="entity-relations-edge"]')]).toHaveLength(4);
  // The box is announced by its own words and its kind; the row by its words and its marks.
  expect(container.querySelector('[data-node="a"]')?.getAttribute('aria-label')).toBe('Alpha, demo.service');
  expect(container.querySelector('[data-row="b2"]')?.getAttribute('aria-label')).toBe('events, stable');
});

test('an answer holding no entity is an honest empty state, in the template’s own words', async () => {
  const plain = await show({ boxes: [] });
  expect(plain.querySelector('[data-testid="entity-relations-empty"]')?.textContent).toBe('The graph answers no entity for this picture.');
  const spoken = await show({ boxes: [] }, { ...PARAMS, emptyText: { en: 'No tables in this database.', ru: 'В этой базе нет таблиц.' } });
  expect(spoken.querySelector('[data-testid="entity-relations-empty"]')?.textContent).toBe('No tables in this database.');
});

test('a link whose end the answer does not hold is counted under the picture, and the picture is still drawn', async () => {
  const container = await show({ ...DATA, links: [...DATA.links, { from: 'gone', to: 'a' }] });
  expect([...container.querySelectorAll('[data-testid="entity-relations-node"]')]).toHaveLength(3);
  expect(container.querySelector('[data-testid="entity-relations-missing-edges"]')?.textContent).toBe('1 link is not drawn: its end is not in this answer.');
  expect(container.querySelector('[data-testid="entity-relations-missing-rows"]')).toBeNull();
});

test('a list the question cut short is said under the picture, so a page is never shown as the whole one', async () => {
  const cut = { boxes: { edges: DATA.boxes, pageInfo: { hasNextPage: true } }, links: DATA.links };
  const container = await show(cut, { ...PARAMS, nodesPath: 'boxes.edges' });
  expect([...container.querySelectorAll('[data-testid="entity-relations-node"]')]).toHaveLength(3);
  expect(container.querySelector('[data-testid="entity-relations-missing-pages"]')?.textContent)
    .toBe('1 list is shown as its first page only: the question asked for fewer rows than the graph holds.');
});

test('the arrow keys walk the boxes and Enter opens the page the graph names', async () => {
  opened.length = 0;
  const container = await show(DATA);
  const alpha = container.querySelector('[data-node="a"]')!;
  press(alpha, 'ArrowRight');
  expect(document.activeElement?.getAttribute('data-node') ?? null).toBe('b');
  // A press on the box itself opens its page through the app's navigation; a row opens its own entity.
  press(alpha, 'Enter');
  press(container.querySelector('[data-row="a1"]')!, 'Enter');
  expect(opened).toEqual(['/e/demo.service/a', '/e/demo.port/a1']);
  // The leftmost box has nothing to its left: an arrow that reaches no box opens nothing either.
  opened.length = 0;
  press(alpha, 'ArrowLeft');
  expect(opened).toEqual([]);
});

test('a layout that failed says why and offers the press again', async () => {
  const failing = async (): Promise<never> => { throw new Error('the layout chunk did not load'); };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(EntityRelationsSection, { context: context(DATA), layout: failing })); });
  await settle();
  expect(container.querySelector('[data-testid="entity-relations-failed"]')?.textContent).toBe('The picture could not be drawn: the layout chunk did not load');
  expect(container.querySelector('[data-testid="entity-relations-retry"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="entity-relations-node"]')).toBeNull();
});
