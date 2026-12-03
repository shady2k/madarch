/**
 * The entity-relations section (madarch-47vw.18): the neutral picture a template draws — the isolated box, the cycle, the
 * link from a box to itself, two links through different rows, two constraints between the same ends — and the states a
 * reader must tell apart: laying out, genuinely empty, cut short and failed. Every box's title and every row is a link of
 * its own, so a press opens one page; the keyboard walks the boxes.
 */
import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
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

/**
 * Every root a case mounts, so the file leaves none of them behind (ALX-2652). A tree left mounted keeps the language
 * subscription it made in the window it was drawn in, and a later file's language change then updates it after this
 * file has unregistered that window: the run dies in React's scheduler on a `window` that is gone, in a file that has
 * nothing to do with the relations picture.
 */
const mounted: { readonly root: ReturnType<typeof createRoot>; readonly container: HTMLDivElement }[] = [];

function mount(): { readonly root: ReturnType<typeof createRoot>; readonly container: HTMLDivElement } {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  return { root, container };
}

afterEach(async () => {
  await act(async () => {
    for (const { root, container } of mounted.splice(0)) { root.unmount(); container.remove(); }
  });
});

/** The answer a template asks: three boxes, the rows inside them, and the links between rows and boxes. */
const DATA = {
  boxes: [
    {
      node: { id: 'a', kind: 'demo.service', label: 'Alpha' },
      rows: { edges: [{ node: { id: 'a1', kind: 'demo.port', label: 'http' }, marks: ['required'], to: { edges: [{ edgeId: 'row-link', to: 'b1' }] } }] },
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
    { edgeId: 'calls-1', from: 'a', to: 'b', label: 'calls' },
    // A second constraint between the same ends, with the same words: it is drawn, not folded into the first.
    { edgeId: 'calls-2', from: 'a', to: 'b', label: 'calls' },
    { edgeId: 'loop', from: 'b', to: 'b' },
    { edgeId: 'through-row', from: 'a1', to: 'b1' },
    { edgeId: 'to-c', from: 'b', to: 'c' },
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

test('a projected picture waits for later pages before laying out field ports and their marks', async () => {
  const data = {
    edges: [
      { node: { rowType: 'BOX', entity: { id: 'a', kind: 'demo.service', label: 'Alpha' } } },
      { node: { rowType: 'FIELD', ownerId: 'a', entity: { id: 'a1', kind: 'demo.port', label: 'http', optional: false } } },
    ],
    pageInfo: { hasNextPage: true, endCursor: 'page-one' },
  };
  const last = {
    edges: [
      { node: { rowType: 'BOX', entity: { id: 'b', kind: 'demo.service', label: 'Beta' } } },
      { node: { rowType: 'FIELD', ownerId: 'b', entity: { id: 'b1', kind: 'demo.port', label: 'rpc' } } },
      { node: { rowType: 'LINK', edgeId: 'wire', fromId: 'a1', toId: 'b1' } },
    ],
    pageInfo: { hasNextPage: false, endCursor: 'page-two' },
  };
  let release: (answer: unknown) => void = () => undefined;
  const pause = new Promise(resolve => { release = resolve; });
  const { root, container } = mount();
  const cursors: (string | null)[] = [];
  const graphs: RelationModel[] = [];
  const held = {
    ...context(data, { projection: true, fieldMarks: [{ path: 'optional', value: false, label: { en: 'Required' } }], outgoingMark: { en: 'Outgoing' } }),
    loadSection: async (id: string, cursor: string | null): Promise<unknown> => {
      expect(id).toBe('relations');
      cursors.push(cursor);
      return await pause;
    },
  };
  await act(async () => {
    root.render(createElement(EntityRelationsSection, { context: held, layout: async (model: RelationModel) => {
      graphs.push(model);
      return inARow(model);
    } }));
  });
  expect(cursors).toEqual(['page-one']);
  expect(graphs).toHaveLength(0);
  await act(async () => { release(last); });
  expect(graphs).toHaveLength(1);
  expect(graphs[0]?.edges).toEqual([{ id: 'wire', from: { node: 'a', field: 'a1' }, to: { node: 'b', field: 'b1' } }]);
  expect(graphs[0]?.nodes.map(node => node.fields[0]?.marks)).toEqual([['Required', 'Outgoing'], []]);
  expect(container.querySelectorAll('[data-testid="entity-relations-edge"]')).toHaveLength(1);
});

test('a late continuation cannot replace a newly opened diagram', async () => {
  const connection = (id: string, cursor: string | null) => ({
    edges: [{ node: { rowType: 'BOX', entity: { id, kind: 'demo.box', label: id } } }],
    pageInfo: { hasNextPage: cursor !== null, endCursor: cursor },
  });
  const params = { projection: true };
  const { root, container } = mount();
  let signal: AbortSignal | undefined;
  let finish: (answer: unknown) => void = () => undefined;
  const pending = new Promise(resolve => { finish = resolve; });
  const earlier = {
    ...context(connection('earlier', 'after-earlier'), params),
    loadSection: async (_id: string, _cursor: string | null, request: AbortSignal) => {
      signal = request;
      return await pending;
    },
  };
  await act(async () => { root.render(createElement(EntityRelationsSection, { context: earlier, layout: inARow })); });
  await act(async () => {
    root.render(createElement(EntityRelationsSection, { context: context(connection('current', null), params), layout: inARow }));
  });
  expect(signal?.aborted).toBe(true);
  await act(async () => { finish(connection('late', null)); });
  expect(container.querySelectorAll('[data-testid="entity-relations-node"]')).toHaveLength(1);
  expect(container.textContent).toContain('current');
  expect(container.textContent).not.toContain('late');
});

test('a repeated cursor offers a fresh read without laying out a partial diagram', async () => {
  const first = { edges: [], pageInfo: { hasNextPage: true, endCursor: 'same' } };
  const final = {
    edges: [{ node: { rowType: 'BOX', entity: { id: 'ready', kind: 'demo.box', label: 'Ready' } } }],
    pageInfo: { hasNextPage: false, endCursor: 'ready' },
  };
  const { root, container } = mount();
  const cursors: (string | null)[] = [];
  await act(async () => {
    root.render(createElement(EntityRelationsSection, {
      context: {
        ...context(first, { projection: true }),
        loadSection: async (_id, cursor) => { cursors.push(cursor); return cursor === null ? final : first; },
      },
      layout: inARow,
    }));
  });
  expect(container.querySelector('[data-testid="entity-relations-failed"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="entity-relations-node"]')).toBeNull();
  await act(async () => { click(container.querySelector('[data-testid="entity-relations-retry"]')!); });
  expect(cursors).toEqual(['same', null]);
  expect(container.querySelector('[data-testid="entity-relations-node"]')).not.toBeNull();
});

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

async function show(data: unknown, params?: Readonly<Record<string, unknown>>, layout: typeof inARow = inARow): Promise<HTMLDivElement> {
  const { container, root } = mount();
  await act(async () => { root.render(createElement(EntityRelationsSection, { context: context(data, params), layout })); });
  await settle();
  return container;
}

/** One keyboard press, as a reader makes it on the focused box. */
function press(element: Element, key: string): void {
  element.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

/** One press with the left button, as a reader makes it on a link. */
function click(element: Element): void {
  element.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
}

test('the picture says it is being laid out, then draws every box, its rows and its links', async () => {
  // The layout is held until the case releases it, so the state a reader sees first is the one under test.
  let release: () => void = () => undefined;
  const pause = new Promise<void>((resolve) => { release = resolve; });
  const delayed = async (model: RelationModel): Promise<RelationLayout> => { await pause; return await inARow(model); };
  const { container, root } = mount();
  await act(async () => { root.render(createElement(EntityRelationsSection, { context: context(DATA), layout: delayed })); });
  expect(container.querySelector('[data-testid="entity-relations-loading"]')).not.toBeNull();
  await act(async () => { release(); });
  await settle();
  expect(container.querySelector('[data-testid="entity-relations-loading"]')).toBeNull();
  expect([...container.querySelectorAll('[data-testid="entity-relations-node"]')].map((node) => node.getAttribute('data-node'))).toEqual(['a', 'b', 'c']);
  expect([...container.querySelectorAll('[data-testid="entity-relations-row"]')].map((row) => row.getAttribute('data-row'))).toEqual(['a1', 'b1', 'b2']);
  // A box, a box-to-itself loop, a row-to-row link and two more links, plus the link the row itself names: all six are
  // drawn, and the two constraints between the same boxes are two arrows.
  expect([...container.querySelectorAll('[data-testid="entity-relations-edge"]')]).toHaveLength(6);
  // The box is announced by its own words and its kind; the row by its words and its marks.
  expect(container.querySelector('[data-node="a"]')?.getAttribute('aria-label')).toBe('Alpha, demo.service');
  expect(container.querySelector('[data-row="b2"]')?.getAttribute('aria-label')).toBe('events, stable');
});

test('an answer holding no entity is an honest empty state, in the template’s own words', async () => {
  const plain = await show({ boxes: [] });
  expect(plain.querySelector('[data-testid="entity-relations-empty"]')?.textContent).toBe('The graph answers no entity for this picture.');
  expect(plain.querySelector('[data-testid="entity-relations-nothing-drawn"]')).toBeNull();
  const spoken = await show({ boxes: [] }, { ...PARAMS, emptyText: { en: 'No tables in this database.', ru: 'В этой базе нет таблиц.' } });
  expect(spoken.querySelector('[data-testid="entity-relations-empty"]')?.textContent).toBe('No tables in this database.');
});

test('an answer cut short before its first box says what it holds, never that the graph is empty', async () => {
  const cut = { boxes: { edges: [], pageInfo: { hasNextPage: true } }, links: { edges: [], pageInfo: { hasNextPage: false } } };
  const container = await show(cut, { ...PARAMS, nodesPath: 'boxes.edges', edgesPath: 'links.edges' });
  expect(container.querySelector('[data-testid="entity-relations-empty"]')).toBeNull();
  expect(container.querySelector('[data-testid="entity-relations-nothing-drawn"]')?.textContent).toBe('The answer holds no entity this picture can draw.');
  expect(container.querySelector('[data-testid="entity-relations-missing-pages"]')?.textContent)
    .toBe('1 list is shown as its first page only: the question asked for fewer rows than the graph holds.');
});

test('an answer whose every row names no entity says what it holds, not that the graph is empty', async () => {
  const nameless = { boxes: [{ node: { label: 'No identity' }, rows: { edges: [] } }], links: [] };
  const container = await show(nameless);
  expect(container.querySelector('[data-testid="entity-relations-empty"]')).toBeNull();
  expect(container.querySelector('[data-testid="entity-relations-nothing-drawn"]')?.textContent).toBe('The answer holds no entity this picture can draw.');
  expect(container.querySelector('[data-testid="entity-relations-missing-rows"]')?.textContent).toBe('1 row is left out: the graph names no entity for it.');
});

test('a link whose end the answer does not hold is counted under the picture, and the picture is still drawn', async () => {
  const container = await show({ ...DATA, links: [...DATA.links, { edgeId: 'dangling', from: 'gone', to: 'a' }] });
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

test('a box and a row are links of their own: a press opens one page, and the address is the entity’s', async () => {
  opened.length = 0;
  const container = await show(DATA);
  const alpha = container.querySelector('[data-node="a"]')!;
  const row = container.querySelector('[data-row="a1"]')!;
  expect(alpha.getAttribute('href')).toBe('/e/demo.service/a');
  expect(row.getAttribute('href')).toBe('/e/demo.port/a1');
  // A press on a row opens the row's entity once — never also the table the row stands in.
  click(row);
  expect(opened).toEqual(['/e/demo.port/a1']);
  opened.length = 0;
  click(alpha);
  expect(opened).toEqual(['/e/demo.service/a']);
  // The box's title is a link too: the picture of a box that names no kind opens nothing and carries no address.
  const plain = await show({ boxes: [{ node: { id: 'x', label: 'Nameless' }, rows: { edges: [] } }], links: [] });
  const nameless = plain.querySelector('[data-node="x"]')!;
  expect(nameless.getAttribute('href')).toBeNull();
  opened.length = 0;
  click(nameless);
  expect(opened).toEqual([]);
});

test('the arrow keys walk the boxes and Enter opens the page the graph names', async () => {
  opened.length = 0;
  const container = await show(DATA);
  const alpha = container.querySelector('[data-node="a"]')!;
  press(alpha, 'ArrowRight');
  expect(document.activeElement?.getAttribute('data-node') ?? null).toBe('b');
  // A press on the box itself opens its page through the app's navigation; a row opens its own entity, once.
  press(alpha, 'Enter');
  press(container.querySelector('[data-row="a1"]')!, 'Enter');
  expect(opened).toEqual(['/e/demo.service/a', '/e/demo.port/a1']);
  // The leftmost box has nothing to its left: an arrow that reaches no box opens nothing either.
  opened.length = 0;
  press(alpha, 'ArrowLeft');
  expect(opened).toEqual([]);
});

test('a new answer is never drawn in the previous answer’s layout', async () => {
  const releases: (() => void)[] = [];
  const delayed = async (model: RelationModel): Promise<RelationLayout> => {
    await new Promise<void>((resolve) => { releases.push(resolve); });
    return await inARow(model);
  };
  const { container, root } = mount();
  await act(async () => { root.render(createElement(EntityRelationsSection, { context: context(DATA), layout: delayed })); });
  await act(async () => { releases[0]!(); });
  await settle();
  expect([...container.querySelectorAll('[data-testid="entity-relations-node"]')].map((node) => node.getAttribute('data-node'))).toEqual(['a', 'b', 'c']);
  const next = {
    boxes: [{ node: { id: 'x', kind: 'demo.service', label: 'Xi' }, rows: { edges: [] } }],
    links: [],
  };
  // The answer changes while the previous picture is laid out: that frame shows the laying-out state, not the old boxes.
  await act(async () => { root.render(createElement(EntityRelationsSection, { context: context(next), layout: delayed })); });
  expect(container.querySelector('[data-testid="entity-relations-loading"]')).not.toBeNull();
  expect(container.querySelector('[data-node="a"]')).toBeNull();
  await act(async () => { releases[1]!(); });
  await settle();
  expect([...container.querySelectorAll('[data-testid="entity-relations-node"]')].map((node) => node.getAttribute('data-node'))).toEqual(['x']);
});

test('a layout that failed says why and offers the press again', async () => {
  const failing = async (): Promise<never> => { throw new Error('the layout chunk did not load'); };
  const { container, root } = mount();
  await act(async () => { root.render(createElement(EntityRelationsSection, { context: context(DATA), layout: failing })); });
  await settle();
  expect(container.querySelector('[data-testid="entity-relations-failed"]')?.textContent).toBe('The picture could not be drawn: the layout chunk did not load');
  expect(container.querySelector('[data-testid="entity-relations-retry"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="entity-relations-node"]')).toBeNull();
});

test('a link the graph gave no words to stands as its rows, without a caption that names nothing', async () => {
  // The link list of a table's page: the templates ask it with their own title (`Foreign keys`), and a constraint the
  // graph names nothing leaves no term behind (madarch-47vw.20) — the rows, their order and their evidence stand as they
  // were, and the word "Unnamed relation" over them, which named no constraint, is gone.
  const container = await show(DATA, { ...PARAMS, linkListTitle: { en: 'Foreign keys', ru: 'Внешние ключи' } });
  const list = container.querySelector('[data-testid="entity-relations-link-list"]');
  expect(list?.textContent).toContain('Foreign keys');
  expect(list?.textContent).not.toContain('Unnamed relation');
  // The named groups keep their terms — two constraints between the same ends are two links of one word; the three
  // wordless links stand below them as rows of their own.
  expect([...list?.querySelectorAll('dt') ?? []].map((term) => term.textContent)).toEqual(['calls', 'calls']);
  const rows = list?.querySelector('[data-testid="entity-relations-link-rows"]');
  expect(rows).not.toBeNull();
  expect(rows?.querySelectorAll('a').length).toBeGreaterThan(0);
});

test('every case leaves no picture mounted for the file that follows', () => {
  // The last case ran before this one's own cleanup, so what stands here is what the file would have left behind: a tree
  // it mounted outside `mount`, or a tree its cleanup did not take down, is a language subscriber the next file's
  // language change would reach in a window that is gone (ALX-2652).
  expect(mounted).toHaveLength(0);
  expect(document.body.childElementCount).toBe(0);
});
