/**
 * The app's one page view (decision 0036, sections 6 and 7): the bootstrap is read once, a page is one operation, and a
 * press on the table's next page asks that same operation again. The graph is a stub: the shapes it answers here are the
 * shapes the real schema answers.
 */
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { parse } from 'yaml';

/**
 * The addresses the frame asked its ERD frame for (ALX-3440, defect 1). The frame is a document of its own, so the page test
 * names that document here: an empty answer would leave the pane without the data it reads.
 */
const diagramReads: string[] = [];
GlobalRegistrator.register({ url: 'http://localhost/', settings: { fetch: { interceptor: { async beforeAsyncRequest({ request, window }) {
  if (new URL(request.url).pathname !== '/render/diagram') return;
  diagramReads.push(request.url);
  return new window.Response('<!doctype html><html><body><script type="application/json" id="madarch-erd-data">{"state":"ready","constraints":[]}</script></body></html>', { headers: { 'content-type': 'text/html' } });
} } } } });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { App } = await import('./app.js');
const { connectionGeneration, connectionState, reportOffline, reportOnline, retryNow } = await import('./connection.js');
const { readProblems, refreshFillStatus } = await import('./components/command.js');
const { postQuery } = await import('./client.js');
const { i18n, languageStorageKey } = await import('./i18n.js');

afterAll(() => { GlobalRegistrator.unregister(); });

const TEMPLATE = `template: probe
sections:
  - id: header
    component: header
    query: |
      id
      kind
      label
    params:
      titlePath: label
      kindPath: kind
  - id: records
    component: table
    query: |
      id
      instances(first: $records_first, after: $records_after) {
        edges {
          node {
            id
            kind
            label
            template
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
        totalCount
      }
    params:
      path: instances
      pageSize: 2
      columns:
        - label: { en: Label }
          path: node.label
`;

const ID = '00000000-0000-0000-0000-00000000dead';
const searchReads: string[] = [];
const SEARCH_TEMPLATE = readFileSync(new URL('../../../catalog/templates/pages/search.yaml', import.meta.url), 'utf8');
/** A table's page with a projected ERD: the picture names the page's subject (ALX-3440, defect 1). */
const ERD_TEMPLATE = `template: erd-probe
sections:
  - id: header
    component: header
    query: |
      id
      kind
      label
    params:
      titlePath: label
      kindPath: kind
  - id: diagram
    component: diagram
    'on': root
    query: |
      relationProjection(id: $id, mode: NEIGHBORS, first: $diagram_first) {
        edges { node { rowType ownerId edgeId fromId toId entity { id kind label } } }
        pageInfo { hasNextPage endCursor }
      }
    params:
      renderer: archify
      variant: erd
`;

/**
 * A page whose picture draws a kind the page's own answer does not hold: the ERD of a database draws its tables. Its
 * relations section states an edge the picture never reads, inside the relations it excludes (the review of ALX-3478).
 */
const QUILL_TEMPLATE = `template: quill
sections:
  - id: header
    component: header
    query: |
      id
      kind
      label
    params:
      titlePath: label
      kindPath: kind
  - id: mentions
    component: relations
    'on': root
    query: |
      outgoing(excludeEdges: ["quill.sheet-list"]) {
        edges { node { edge label to { id kind label } } }
        totalCount
      }
    params:
      path: .
      layout: list
      omitEmpty: true
  - id: diagram
    component: diagram
    'on': root
    query: |
      relationProjection(id: $id, mode: MEMBERS, members: {edge: "quill.file-box", direction: OUT}) {
        edges { node { rowType ownerId edgeId fromId toId entity { id kind label ... on KindQuillFile { name } } } }
      }
    params:
      renderer: archify
      variant: erd
`;

const bootstrap = {
  structureRevision: 'r1',
  home: null,
  catalogueTemplate: 'probe',
  templates: [{ name: 'probe', body: TEMPLATE }, { name: 'search', body: SEARCH_TEMPLATE }],
  // An entity of the fixture's kind opens the same probe template: a page the app composes, not a missing one.
  recordTemplates: [{ kind: 'a.b', template: 'probe' }],
  ownTemplates: [],
  roles: ['analyst'],
  roleLeads: [],
};

const navigation = {
  product: 'Madarch',
  groups: [{ name: 'code', labels: { en: 'Code', ru: 'Код' }, short: null, open: false, parent: null }],
  kinds: [{ kind: 'a.b', one: 'A', many: 'As', definition: null, taken: true, authored: false, group: 'code', nav: null, count: 2, entryId: ID, purpose: null, audience: null }],
  purposes: [],
};

const requests: { query: string; variables: Record<string, unknown> }[] = [];
/** The operations a page asked for: the frame's bootstrap and products reads are not pages. */
const pageReads = (): { query: string; variables: Record<string, unknown> }[] => requests.filter((one) => !one.query.includes('bootstrap') && !one.query.includes('products') && !one.query.includes('fillPlan'));
let readerRole = 'everything';
let previousLanguage: string;
let cataloguePage: 'kind' | 'graph' | undefined;
/** The catalogue's own template the fixture publishes: the kind's entry page, or its files records page. */
let catalogueTemplateName = 'catalogue-entity';

const catalogueTemplates = ['entity', 'catalogue', 'catalogue-entity', 'catalogue-code-file'].map((name) => ({
  name, body: readFileSync(new URL(`../../../catalog/templates/pages/${name}.yaml`, import.meta.url), 'utf8'),
}));
const catalogueKindId = (index: number): string => `00000000-0000-0000-0000-${String(index).padStart(12, '0')}`;
const largeCatalogue = Array.from({ length: 505 }, (_, index) => ({
  id: catalogueKindId(index),
  name: `category.kind-${String(index).padStart(3, '0')}`,
  label: `Kind ${index} with a localized description of its name`,
  area: index < 500 ? 'code' : 'design',
})).map((kind, index, all) => ({
  ...kind,
  derivesFrom: index === 0 ? [] : [all[index - 1]],
}));

/** The catalogue's own index (ALX-3059) as its section's query answers it. */
const catalogueIndex = {
  kinds: navigation.kinds.map((one) => ({
    key: one.kind, one: one.one, many: one.many, definition: one.definition, group: one.group,
    count: one.count, inProduct: one.taken, templatePolicy: one.taken ? 'page' : 'none', entryId: one.taken ? one.entryId : null,
  })),
  groups: navigation.groups,
};

function answerFor(query: string, variables: Record<string, unknown>): unknown {
  if (query.includes('bootstrap')) return { data: {
    bootstrap: cataloguePage === undefined ? bootstrap : {
      ...bootstrap, catalogueTemplate: catalogueTemplateName, templates: [...bootstrap.templates, ...catalogueTemplates],
    },
    navigation: cataloguePage === 'kind' ? {
      ...navigation,
      kinds: [{ ...navigation.kinds[0], many: 'Databases' }],
    } : navigation,
  } };
  // The frame's product menu reads the served products through the same API; it is the frame's answer, not a page's.
  if (query.includes('products')) return { data: { products: { current: 'shop', products: [] } } };
  if (query.includes('query Navigation')) return { data: { navigation } };
  const after = variables['records_after'];
  return {
    data: {
      s_header: { id: ID, kind: 'catalogue', label: 'A kind' },
      ...(cataloguePage === 'kind' ? {
        s_fillKind: { name: 'a.b' },
        s_facts: { definition: 'Storage for structured data' },
        s_dependencies: { name: 'a.b', label: 'Database' },
      } : {}),
      ...(cataloguePage === 'graph' ? { s_catalogue: catalogueIndex, s_dependencies: { kinds: largeCatalogue } } : {}),
      s_records: {
        facetsLanguage: { groupBy: [{ key: 'typescript', count: 2 }] },
        facetsClass: { groupBy: [{ key: 'source', count: 2 }] },
        instances: {
          totalCount: 3,
          pageInfo: { hasNextPage: after === undefined, endCursor: 'cursor-2' },
          edges: (after === undefined ? ['one', 'two'] : ['three']).map((label) => ({ node: { id: `${label}-id`, kind: 'a.b', label, template: 'entity' } })),
        },
      },
    },
  };
}

beforeEach(async () => {
  requests.length = 0;
  searchReads.length = 0;
  diagramReads.length = 0;
  cataloguePage = undefined;
  catalogueTemplateName = 'catalogue-entity';
  readerRole = 'everything';
  previousLanguage = i18n.language;
  await i18n.changeLanguage('en');
  try { window.localStorage.clear(); } catch { /* no storage */ }
  // The frame's «Заполнить…» button reads the product's command state, and the change stream is silent here.
  (globalThis as { EventSource?: unknown }).EventSource = undefined;
  (globalThis as { fetch: typeof fetch }).fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (path.includes('/api/graph/search?')) {
      const query = new URL(path, 'http://localhost').searchParams.get('query')!;
      searchReads.push(query);
      const hits = query === 'repository' ? [{ ref: { uid: ID }, kind: 'demo.repository', label: 'Repository', match: {} }] : [];
      return Response.json({ data: { hits, total: hits.length } });
    }
    if (!path.endsWith('/graphql')) {
      const command = path.includes('/api/settings')
        ? { role: readerRole, asked: true, roles: ['analyst', 'everything'] }
        : path.includes('/api/problems')
          ? { open: 3, closed: 0, dismissed: 0, sections: { code: 3, documents: 0, wiki: 0 } }
          : path.includes('/api/status')
            ? { publication: 'published', fill: { state: 'idle' } }
            : path.includes('/api/fill-plans') ? { order: [], kinds: [], catalogue: [], requiresAgent: false, unproduced: [] } : {};
      return new Response(JSON.stringify(command), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    requests.push({ query: body.query, variables: body.variables ?? {} });
    return new Response(JSON.stringify(answerFor(body.query, body.variables ?? {})), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
});

afterEach(async () => {
  await i18n.changeLanguage(previousLanguage);
  try { window.localStorage.removeItem(languageStorageKey); } catch { /* no storage */ }
});

async function settle(): Promise<void> {
  for (let at = 0; at < 8; at += 1) await act(async () => { await Promise.resolve(); });
}

async function render(opening = true): Promise<{ container: HTMLElement; close: () => Promise<void> }> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(App)); });
  await settle();
  if (opening) {
    const source = globalThis.EventSource as unknown as { all?: { emit(data: string): void }[] } | undefined;
    await act(async () => {
      source?.all?.at(-1)?.emit(JSON.stringify({ revision: '1', catalogue: 'c1', fact: 'f1', run: 'r1' }));
    });
    await settle();
  }
  return { container, close: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
}

test('the sidebar kind opens its records and fill action, with a link to kind help', async () => {
  cataloguePage = 'kind';
  window.history.pushState({}, '', '/');
  const page = await render();
  try {
    await act(async () => { page.container.querySelector<HTMLButtonElement>('[data-testid="nav-group"]')?.click(); });
    const link = page.container.querySelector<HTMLAnchorElement>('[data-testid="nav-kind"]');
    expect(link?.textContent).toContain('Databases');
    await act(async () => { link?.click(); });
    await settle();
    expect(window.location.pathname).toBe(`/e/catalogue/${ID}`);
    const article = page.container.querySelector('[data-testid="page"]');
    expect(article?.querySelector('[data-testid="fill-kind"]')?.textContent).toContain('Fill');
    expect(article?.querySelector('[data-section="records"]')?.textContent).toContain('one');
    expect(Boolean(article?.querySelector('[data-section="facts"]'))).toBe(false);
    expect(Boolean(article?.querySelector('[data-section="dependencies"]'))).toBe(false);
    expect(window.location.search).toBe('?view=records');
    expect(pageReads().at(-1)?.query).not.toContain('s_dependencies');
    const about = article?.querySelector<HTMLButtonElement>('[data-testid="kind-view-about"]');
    expect(about?.textContent).toBe('About');
    await act(async () => { about?.click(); });
    await settle();
    const help = page.container.querySelector('[data-testid="page"]');
    expect(help?.querySelector('[data-section="facts"]')?.textContent).toContain('Storage for structured data');
    expect(Boolean(help?.querySelector('[data-section="dependencies"]'))).toBe(true);
    expect(page.container.querySelector('[data-testid="nav-catalogue"]')?.getAttribute('href')).toBe('/p/catalogue');
    await act(async () => { page.container.querySelector<HTMLAnchorElement>('[data-testid="nav-kind"]')?.click(); });
    await settle();
    expect(page.container.querySelector('[data-section="records"]')?.textContent).toContain('one');
  } finally {
    await page.close();
    window.history.pushState({}, '', '/');
  }
});

test('the catalogue only sends a bounded area diagram to Mermaid', async () => {
  cataloguePage = 'graph';
  const mermaid = (await import('mermaid')).default;
  const initialize = spyOn(mermaid, 'initialize').mockImplementation(() => {});
  const draw = spyOn(mermaid, 'render').mockResolvedValue({ svg: '<svg></svg>', diagramType: 'flowchart-v2' });
  window.history.pushState({}, '', '/p/catalogue');
  const page = await render();
  try {
    expect(page.container.querySelector('[data-section="dependencies"]')?.textContent).toContain('Dependency graph');
    const source = draw.mock.calls.at(-1)?.[1];
    expect(source).toBeDefined();
    expect(source!.length).toBeLessThan(10_000);
    expect(source).toContain('Kind 0 with a localized');
    expect(source).not.toContain('Kind 504 with a localized');
    await act(async () => { page.container.querySelector<HTMLButtonElement>('[data-testid="dependencies-next"]')?.click(); });
    await settle();
    const next = draw.mock.calls.at(-1)?.[1];
    expect(next).not.toBe(source);
    expect(next).toContain('Kind 15 with a localized');
    expect(next).toContain('Kind 16 with a localized');

    const area = page.container.querySelector('[data-testid="dependencies-area"]');
    await act(async () => {
      area?.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    const design = document.querySelector<HTMLElement>('[data-testid="dependencies-area-design"]');
    expect(Boolean(design)).toBe(true);
    await act(async () => { design?.click(); });
    await settle();
    const switched = draw.mock.calls.at(-1)?.[1];
    expect(switched).toContain('Kind 504 with a localized');
    expect(switched).toContain('Kind 499 with a localized');
    expect(switched).not.toContain('Kind 0 with a localized');
    expect(switched!.length).toBeLessThan(10_000);
  } finally {
    await page.close();
    draw.mockRestore();
    initialize.mockRestore();
    window.history.pushState({}, '', '/');
  }
});

test('a filter typed into the catalogue keeps its table, its focus and asks the page no second time (ALX-3122)', async () => {
  cataloguePage = 'graph';
  window.history.pushState({}, '', '/p/catalogue');
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  const page = await render();
  try {
    const search = page.container.querySelector<HTMLInputElement>('[data-testid="catalogue-search"]');
    expect(search).not.toBeNull();
    const asked = pageReads().length;
    const operations = () => pageReads().filter(one => one.query.includes('s_catalogue'));
    const initialOperations = operations().length;
    // The areas stand collapsed until the reader opens one; the kinds of the chosen area are the page's rows.
    const row = page.container.querySelector<HTMLButtonElement>('[data-testid="master-detail-row"][data-group="code"]');
    await act(async () => { row?.click(); });
    await settle();
    const table = page.container.querySelector('[data-testid="catalogue-kinds"]');
    expect(table).not.toBeNull();
    await act(async () => { search!.focus(); });
    // A word typed letter by letter: every press writes the address, and none of them reads the page again.
    for (const word of ['A', 'As']) {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        setter?.call(search, word);
        search!.dispatchEvent(new Event('input', { bubbles: true }));
        search!.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await settle();
    }
    expect(page.container.querySelector('[data-testid="catalogue-kinds"]')).toBe(table);
    expect(document.activeElement).toBe(search);
    expect(pageReads()).toHaveLength(asked);
    expect(window.location.search).toContain('q=As');
    search!.setSelectionRange(1, 1);
    await openStream({ revision: '2', catalogue: 'c2' });
    expect(operations()).toHaveLength(initialOperations + 1);
    const afterRefresh = pageReads().length;
    expect(page.container.querySelector('[data-testid="catalogue-kinds"]')).toBe(table);
    expect(document.activeElement).toBe(search);
    expect(search?.value).toBe('As');
    expect(search?.selectionStart).toBe(1);
    expect(window.location.search).toContain('q=As');
    // The page did not move, so the tab in front keeps the name its page gave it: no «Loading…», and no other tab of the
    // window comes forward because of a filter (ALX-3122).
    const tabs = [...page.container.querySelectorAll('[data-testid="tab"]')];
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.getAttribute('data-active')).toBe('true');
    expect(tabs[0]?.textContent).not.toContain('Loading');
    // A press on the menu's own catalogue address resets the slice the address carries, and the page follows it without
    // a load of its own (ALX-3097 kept for ALX-3122: the press is still the way back to the whole catalogue).
    await act(async () => { page.container.querySelector<HTMLAnchorElement>('[data-testid="nav-catalogue"]')?.click(); });
    await settle();
    expect(window.location.pathname).toBe('/p/catalogue');
    expect(window.location.search).toBe('');
    expect((page.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement).value).toBe('');
    expect(pageReads()).toHaveLength(afterRefresh);
    // Back returns to the slice the address held before the press, and forward clears it again: neither asks the page.
    await act(async () => {
      window.history.replaceState({}, '', '/p/catalogue?q=As');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    expect((page.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement).value).toBe('As');
    await act(async () => {
      window.history.replaceState({}, '', '/p/catalogue');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    expect((page.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement).value).toBe('');
    expect(pageReads()).toHaveLength(afterRefresh);
  } finally {
    await page.close();
    window.history.pushState({}, '', '/');
  }
});

test('a checkbox in the catalogue writes the address, keeps the page and asks it nothing, and the graph steps aside (ALX-3148, items 2 and 3)', async () => {
  cataloguePage = 'graph';
  window.history.pushState({}, '', '/p/catalogue');
  const page = await render();
  try {
    const asked = pageReads().length;
    const steps = window.history.length;
    expect(page.container.querySelector('[data-section="dependencies"]')).not.toBeNull();
    // «Выбрать виды» is the page's own mode: the address states it through `replaceState`, the page keeps standing, and the
    // dependency graph says nothing under the panel that presses «К настройке запуска».
    await act(async () => { page.container.querySelector<HTMLButtonElement>('[data-testid="catalogue-select"]')?.click(); });
    await settle();
    expect(window.location.search).toBe('?select=1');
    expect(window.history.length).toBe(steps);
    expect(pageReads()).toHaveLength(asked);
    expect(page.container.querySelector('[data-section="dependencies"]')).toBeNull();
    const row = page.container.querySelector<HTMLButtonElement>('[data-testid="master-detail-row"][data-group="code"]');
    await act(async () => { row?.click(); });
    await settle();
    const table = page.container.querySelector('[data-testid="catalogue-kinds"]');
    expect(table).not.toBeNull();
    // A press on a kind's checkbox is the page's state too: the address carries the kinds, the catalogue stays mounted, its
    // GraphQL answer stands, and nothing of the frame says the page moved.
    await act(async () => { page.container.querySelector<HTMLButtonElement>('[data-testid="catalogue-kind-check-a.b"]')?.click(); });
    await settle();
    expect(new URLSearchParams(window.location.search).get('kinds')).toBe('a.b');
    expect(window.history.length).toBe(steps);
    expect(page.container.querySelector('[data-testid="catalogue-kinds"]')).toBe(table);
    expect(pageReads()).toHaveLength(asked);
    expect(page.container.querySelector('[data-testid="page-loading"]')).toBeNull();
    // A Back to the mode without kinds is the same page at another state, read from the address, and no read of its own: the
    // rows stay mounted and the checkbox is unchecked again.
    await act(async () => {
      window.history.replaceState({}, '', '/p/catalogue?select=1&area=code');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    expect(new URLSearchParams(window.location.search).get('kinds')).toBeNull();
    expect(page.container.querySelector('[data-testid="catalogue-kinds"]')).toBe(table);
    expect(page.container.querySelector('[data-testid="catalogue-kind-check-a.b"]')?.getAttribute('data-state')).toBe('unchecked');
    expect(pageReads()).toHaveLength(asked);
    // Leaving the mode brings the graph back where it stands.
    await act(async () => { page.container.querySelector<HTMLButtonElement>('[data-testid="catalogue-exit"]')?.click(); });
    await settle();
    expect(new URLSearchParams(window.location.search).get('select')).toBeNull();
    expect(page.container.querySelector('[data-section="dependencies"]')).not.toBeNull();
    expect(pageReads()).toHaveLength(asked);
  } finally {
    await page.close();
    window.history.pushState({}, '', '/');
  }
});

test('a deep link into the catalogue\'s selection mode composes the page with the kinds it names (ALX-3148, item 2)', async () => {
  cataloguePage = 'graph';
  window.history.pushState({}, '', '/p/catalogue?select=1&kinds=a.b');
  const page = await render();
  try {
    // The address is the page the answer was composed for: the mode and the kinds stand in the operation's variables. The
    // page's own command reads (its fill plan, the runs beside it) are no page read of this case.
    const read = pageReads().find((one) => one.query.includes('s_catalogue'));
    expect(read?.variables['select']).toBe('1');
    expect(read?.variables['kinds']).toBe('a.b');
    expect(page.container.querySelector('[data-testid="catalogue-bottom"]')).not.toBeNull();
    expect(page.container.querySelector('[data-section="dependencies"]')).toBeNull();
    const row = page.container.querySelector<HTMLButtonElement>('[data-testid="master-detail-row"][data-group="code"]');
    await act(async () => { row?.click(); });
    await settle();
    // The kind the address names stands checked: the page read its own composed answer, and the address kept it.
    expect(page.container.querySelector('[data-testid="catalogue-kind-check-a.b"]')?.getAttribute('data-state')).toBe('checked');
  } finally {
    await page.close();
    window.history.pushState({}, '', '/');
  }
});

test('one page view is one operation, after one bootstrap', async () => {
  expect(window.location.pathname).toBe('/');
  window.history.pushState({}, '', `/e/catalogue/${ID}`);
  const page = await render();
  try {
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
    expect(page.container.textContent).toContain('A kind');
    expect(page.container.textContent).toContain('one');
    expect(requests.filter((one) => one.query.includes('bootstrap'))).toHaveLength(1);
    const pages = pageReads();
    expect(pages).toHaveLength(1);
    expect(pages[0]?.variables['id']).toBe(ID);
    // The operation aliases each section and asks for the first page of the connection.
    expect(pages[0]?.query).toContain('s_header: entity(id: $id, lang: $lang)');
    expect(pages[0]?.query).toContain('s_records: entity(id: $id, lang: $lang)');
    expect(pages[0]?.variables['records_first']).toBe(2);
  } finally {
    await page.close();
  }
});

test('a press on the next page asks the same operation with the cursor', async () => {
  window.history.pushState({}, '', `/e/catalogue/${ID}`);
  const page = await render();
  try {
    const next = [...page.container.querySelectorAll('button')].find((one) => one.textContent === '→');
    await act(async () => { next?.click(); });
    await settle();
    const pages = pageReads();
    expect(pages).toHaveLength(2);
    expect(pages[1]?.query).toBe(pages[0]?.query);
    expect(pages[1]?.variables['records_after']).toBe('cursor-2');
    expect(page.container.textContent).toContain('three');
  } finally {
    await page.close();
  }
});

test.each([
  ['/p/search', '', 'Nothing matches'],
  ['/p/search?text=example', 'example', 'Nothing matches “example”'],
  ['/p/search?q=repository', 'repository', 'Repository'],
])('a search opened at %s sends the results operation and renders its answer', async (path, text, expected) => {
  window.history.pushState({}, '', path);
  const page = await render();
  try {
    const reads = pageReads();
    expect(reads).toHaveLength(1);
    expect(reads[0]?.query).toContain('s_header: home');
    expect(searchReads).toEqual(text === '' ? [] : [text]);
    expect(page.container.querySelector('[data-section="results"]')?.textContent).toContain(expected);
    expect(page.container.querySelector('[data-testid="page-loading"], [data-testid="wiki-error"]')).toBeNull();
  } finally {
    await page.close();
  }
});

test('Enter in the toolbar opens the results page and searches the submitted words', async () => {
  window.history.pushState({}, '', `/e/catalogue/${ID}`);
  const page = await render();
  try {
    const field = page.container.querySelector<HTMLInputElement>('[data-testid="top-search"]')!;
    await act(async () => {
      field.focus();
      field.value = 'repository';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await act(async () => { await Bun.sleep(220); });
    await settle();

    expect(window.location.pathname + window.location.search).toBe('/p/search?text=repository');
    expect(searchReads).toEqual(['repository']);
    expect(page.container.querySelector('[data-testid="search-page-results"] [data-testid="search-title"]')?.textContent).toBe('Repository');
  } finally {
    await page.close();
  }
});

test('a press outside the toolbar search cancels a pending ask and keeps the list closed', async () => {
  window.history.pushState({}, '', `/e/catalogue/${ID}`);
  const page = await render();
  try {
    const field = page.container.querySelector<HTMLInputElement>('[data-testid="top-search"]')!;
    await act(async () => {
      field.focus();
      field.value = 'repository';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await Bun.sleep(220); });
    await settle();
    expect(searchReads).toEqual(['repository']);
    expect(page.container.querySelector('[data-testid="search-results"]')).not.toBeNull();
    // A new ask is still inside its debounce when the press lands outside the box: it must not reopen the list.
    await act(async () => {
      field.value = 'second';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      document.body.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });
    await act(async () => { await Bun.sleep(220); });
    await settle();
    expect(searchReads).toEqual(['repository']);
    expect(page.container.querySelector('[data-testid="search-results"]')).toBeNull();
  } finally {
    await page.close();
  }
});

test('a path that is no page says so, and asks the graph for nothing', async () => {
  window.history.pushState({}, '', '/nothing/here');
  const page = await render();
  try {
    expect(page.container.textContent).toContain('no page stands at /nothing/here');
    expect(pageReads()).toHaveLength(0);
  } finally {
    await page.close();
  }
});



test('a page change reads its own page and does not read the frame\'s answers again', async () => {
  const frameFetch = globalThis.fetch;
  let problems = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).includes('/api/problems')) problems += 1;
    return await (frameFetch as typeof fetch)(input, init);
  }) as typeof fetch;
  window.history.pushState({}, '', `/e/catalogue/${ID}`);
  const page = await render();
  try {
    const firstPages = pageReads().length;
    expect(firstPages).toBe(1);
    expect(problems).toBe(1);
    await act(async () => {
      window.history.pushState({}, '', '/e/catalogue/00000000-0000-0000-0000-00000000beef');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    expect(pageReads()).toHaveLength(firstPages + 1);
    expect(problems).toBe(1);
  } finally {
    await page.close();
  }
});

test('the saved role is the active role at start', async () => {
  readerRole = 'analyst';
  window.history.pushState({}, '', '/');
  const page = await render();
  try {
    expect(page.container.querySelector('[data-testid="role-menu"]')?.textContent).toContain('Analyst');
  } finally {
    await page.close();
  }
});

test('a server that cannot be reached shows one calm state and comes back by itself', async () => {
  const reachableFetch = globalThis.fetch;
  let reachable = false;
  let failures = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!reachable) {
      failures += 1;
      throw new TypeError('Failed to fetch');
    }
    return await (reachableFetch as typeof fetch)(input, init);
  }) as typeof fetch;
  window.history.pushState({}, '', '/');
  const page = await render();
  try {
    expect(page.container.querySelector('[data-testid="connection-banner"]')?.textContent).toContain('No connection to the madarch server — reconnecting…');
    expect(page.container.querySelector('[data-testid="connection-countdown"]')?.textContent).toMatch(/next attempt in|checking the connection/);
    expect(page.container.querySelector('[data-testid="connection-retry"]')).not.toBeNull();
    expect(page.container.textContent).not.toContain('Failed to fetch');
    // «Повторить сейчас» probes at once.
    const beforeRetry = failures;
    await act(async () => { (page.container.querySelector('[data-testid="connection-retry"]') as HTMLButtonElement | null)?.click(); await new Promise((resolve) => setTimeout(resolve, 60)); });
    expect(failures).toBeGreaterThan(beforeRetry);
    const before = failures;
    // The probe comes by itself, at the first backoff step, and fails again while the server is down.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_200)); });
    expect(failures).toBeGreaterThan(before);
    reachable = true;
    // «Повторить сейчас» lifts the calm state; the frame says so for two seconds, then the line goes.
    await act(async () => { (page.container.querySelector('[data-testid="connection-retry"]') as HTMLButtonElement | null)?.click(); await new Promise((resolve) => setTimeout(resolve, 120)); });
    await settle();
    expect(page.container.querySelector('[data-testid="connection-banner"]')?.getAttribute('data-state')).toBe('restored');
    expect(page.container.textContent).toContain('Connection restored');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 2_200)); });
    await settle();
    expect(page.container.querySelector('[data-testid="connection-banner"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="wiki-app"]')).not.toBeNull();
    expect(page.container.textContent).not.toContain('Failed to fetch');
  } finally {
    await page.close();
  }
}, 10_000);

test('a 503 while the server starts reads as the server starting, not a block error', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ message: 'the graph answered 503' }), { status: 503, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  window.history.pushState({}, '', '/');
  const page = await render();
  try {
    expect(page.container.querySelector('[data-testid="connection-banner"]')?.getAttribute('data-state')).toBe('starting');
    expect(page.container.textContent).toContain('The server is starting…');
    expect(page.container.textContent).not.toContain('the graph answered 503');
    expect(page.container.querySelector('[data-testid="wiki-error"]')).toBeNull();
  } finally {
    await page.close();
  }
}, 10_000);

test('a lost connection keeps the last page data, dimmed, with its time', async () => {
  const frameFetch = globalThis.fetch;
  let lost = false;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (lost) throw new TypeError('Failed to fetch');
    return await (frameFetch as typeof fetch)(input, init);
  }) as typeof fetch;
  window.history.pushState({}, '', `/e/catalogue/${ID}`);
  const page = await render();
  try {
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
    lost = true;
    await act(async () => {
      window.history.pushState({}, '', '/e/catalogue/00000000-0000-0000-0000-00000000beef');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    expect(page.container.querySelector('[data-testid="connection-banner"]')).not.toBeNull();
    expect(page.container.querySelector('[data-testid="page-content"]')?.getAttribute('data-stale')).toBe('true');
    expect(page.container.querySelector('[data-testid="connection-data-as-of"]')?.textContent).toContain('data as of');
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
  } finally {
    await page.close();
  }
}, 10_000);

test('a change event refreshes the navigation and asks the current page again', async () => {
  class FakeSource {
    static last: FakeSource | undefined;
    static readonly all: FakeSource[] = [];
    private readonly listeners: ((event: MessageEvent<string>) => void)[] = [];
    constructor() { FakeSource.last = this; FakeSource.all.push(this); }
    addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void { if (type === 'change') this.listeners.push(listener); (FakeSource as unknown as { registered: number }).registered = ((FakeSource as unknown as { registered: number }).registered ?? 0) + 1; }
    close(): void { /* closed by the app */ }
    emit(data = ''): void { for (const listener of this.listeners) listener({ data } as MessageEvent<string>); }
  }
  (globalThis as { EventSource?: unknown }).EventSource = FakeSource as unknown as typeof EventSource;
  expect(globalThis.EventSource).toBe(FakeSource as unknown as typeof EventSource);
  let bootstraps = 0;
  let pages = 0;
  (globalThis as { fetch: typeof fetch }).fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) return new Response(JSON.stringify(path.includes('/api/problems') ? { open: 3 } : { publication: 'published', fill: { state: 'idle' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    if (body.query.includes('bootstrap')) {
      bootstraps += 1;
      return new Response(JSON.stringify({ data: { bootstrap, navigation: { ...navigation, kinds: navigation.kinds.map((one) => ({ ...one, count: bootstraps })) } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (body.query.includes('products')) return new Response(JSON.stringify({ data: { products: { current: 'shop', products: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    pages += 1;
    return new Response(JSON.stringify(answerFor(body.query, body.variables ?? {})), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  window.history.pushState({}, '', `/e/catalogue/${ID}`);
  const page = await render();
  try {
    expect(bootstraps).toBe(1);
    expect(pages).toBe(1);
    expect(FakeSource.last).toBeDefined();
    expect(FakeSource.all).toHaveLength(1);
    expect((FakeSource as unknown as { registered: number }).registered).toBeGreaterThan(0);
    // The stream opens by naming the revision the page already read: that notice is not a change.
    await act(async () => { for (const source of FakeSource.all) source.emit(JSON.stringify({ revision: '1' })); });
    await settle();
    expect(bootstraps).toBe(1);
    expect(pages).toBe(1);
    await act(async () => { for (const source of FakeSource.all) source.emit(JSON.stringify({ revision: '2', structure: true })); });
    await settle();
    expect(bootstraps).toBe(2);
    expect(pages).toBe(2);
  } finally {
    await page.close();
  }
});

test('a unit publication grows the sidebar before the run ends, without a reload', async () => {
  class FakeSource {
    static readonly all: FakeSource[] = [];
    private readonly listeners: ((event: MessageEvent<string>) => void)[] = [];
    constructor() { FakeSource.all.push(this); }
    addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void { if (type === 'change') this.listeners.push(listener); }
    close(): void { /* closed by the app */ }
    emit(data = ''): void { for (const listener of this.listeners) listener({ data } as MessageEvent<string>); }
  }
  (globalThis as { EventSource?: unknown }).EventSource = FakeSource as unknown as typeof EventSource;
  let navCount = 0;
  let bootstraps = 0;
  let pages = 0;
  const nav = (count: number) => ({ ...navigation, kinds: navigation.kinds.map((one) => ({ ...one, count })) });
  (globalThis as { fetch: typeof fetch }).fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) {
      const command = path.includes('/api/settings')
        ? { role: readerRole, asked: true, roles: ['analyst', 'everything'] }
        : path.includes('/api/problems') ? { open: 0, closed: 0, dismissed: 0, sections: {} } : { publication: 'published', fill: { state: 'idle' } };
      return new Response(JSON.stringify(command), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    if (body.query.includes('bootstrap')) {
      bootstraps += 1;
      return new Response(JSON.stringify({ data: { bootstrap, navigation: nav(navCount) } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (body.query.includes('products')) return new Response(JSON.stringify({ data: { products: { current: 'shop', products: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (body.query.includes('navigation')) {
      return new Response(JSON.stringify({ data: { navigation: nav(navCount) } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    pages += 1;
    return new Response(JSON.stringify(answerFor(body.query, body.variables ?? {})), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  window.history.pushState({}, '', '/e/catalogue/00000000-0000-0000-0000-00000000beef');
  const page = await render();
  try {
    expect(page.container.querySelector('[data-testid="nav-kind"]')).toBeNull();
    // The stream's opening revision is not a change; the unit publication after it is.
    await act(async () => { for (const source of FakeSource.all) source.emit(JSON.stringify({ revision: '1' })); });
    navCount = 4;
    await act(async () => { for (const source of FakeSource.all) source.emit(JSON.stringify({ revision: '2', kinds: ['a.b'], facts: 4 })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    await settle();
    // The group the manifest does not open stands closed; its kinds appear once the reader opens it.
    await act(async () => { (page.container.querySelector('[data-testid="nav-group"]') as HTMLButtonElement | null)?.click(); });
    expect(page.container.querySelector('[data-testid="nav-kind"]')).not.toBeNull();
    expect(page.container.querySelector('[data-testid="nav-count"]')?.textContent).toBe('4');
    expect(page.container.querySelector('[data-testid="nav-kind"]')?.getAttribute('data-changed')).toBe('true');
    // The frame is not rebuilt, and the page reads again with the product's facts: the kinds a notice names are a hint for
    // the frame's highlight, never a promise that no other kind moved in the same window.
    expect(bootstraps).toBe(1);
    expect(pages).toBe(2);
  } finally {
    await page.close();
  }
}, 10_000);

test('a catalogue entry page reads again when the kind it lists changed', async () => {
  class FakeSource {
    static readonly all: FakeSource[] = [];
    private readonly listeners: ((event: MessageEvent<string>) => void)[] = [];
    constructor() { FakeSource.all.push(this); }
    addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void { if (type === 'change') this.listeners.push(listener); }
    close(): void { /* closed by the app */ }
    emit(data = ''): void { for (const listener of this.listeners) listener({ data } as MessageEvent<string>); }
  }
  (globalThis as { EventSource?: unknown }).EventSource = FakeSource as unknown as typeof EventSource;
  let pages = 0;
  (globalThis as { fetch: typeof fetch }).fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) {
      const command = path.includes('/api/settings')
        ? { role: readerRole, asked: true, roles: ['analyst', 'everything'] }
        : path.includes('/api/problems') ? { open: 0, closed: 0, dismissed: 0, sections: {} } : { publication: 'published', fill: { state: 'idle' } };
      return new Response(JSON.stringify(command), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    if (body.query.includes('bootstrap')) return new Response(JSON.stringify({ data: { bootstrap, navigation } }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (body.query.includes('navigation')) return new Response(JSON.stringify({ data: { navigation } }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (body.query.includes('products')) return new Response(JSON.stringify({ data: { products: { current: 'shop', products: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    pages += 1;
    return new Response(JSON.stringify(answerFor(body.query, body.variables ?? {})), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  window.history.pushState({}, '', `/e/catalogue/${ID}`);
  const page = await render();
  try {
    expect(pages).toBe(1);
    // The stream's opening revision is not a change; the unit publication after it is.
    await act(async () => { for (const source of FakeSource.all) source.emit(JSON.stringify({ revision: '1' })); });
    await act(async () => { for (const source of FakeSource.all) source.emit(JSON.stringify({ revision: '2', kinds: ['a.b'], facts: 4 })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    await settle();
    expect(pages).toBe(2);
  } finally {
    await page.close();
  }
}, 10_000);

test('the sidebar\'s «Ждёт вас» count is the problems listing\'s open total', async () => {
  window.history.pushState({}, '', '/');
  const page = await render();
  try {
    expect(page.container.querySelector('[data-testid="nav-problems-count"]')?.textContent).toBe('3');
  } finally {
    await page.close();
  }
});

test('a direct repository page shows loading until its GraphQL content is ready', async () => {
  const readTemplate = (name: string) => ({
    name, body: readFileSync(new URL(`../../../catalog/templates/pages/${name}.yaml`, import.meta.url), 'utf8'),
  });
  const templates = ['entity', 'code-repository'].map(readTemplate);
  const recordKind = (body: string) => (parse(body) as { records: string[] }).records[0]!;
  const repositoryKind = recordKind(templates[1]!.body);
  const fileKind = recordKind(readTemplate('code-file').body);
  window.history.pushState({}, '', `/products/shop/e/${repositoryKind}/${ID}`);
  const originalFetch = globalThis.fetch;
  const pendingBootstrap = Promise.withResolvers<Response>();
  const pendingPage = Promise.withResolvers<Response>();
  const consoleError = spyOn(console, 'error');
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    if (url.endsWith('/graphql')) {
      const { query } = JSON.parse(init?.body ?? '{}') as { query: string };
      if (query.includes('query Bootstrap')) return await pendingBootstrap.promise;
      if (query.includes('query Page')) return await pendingPage.promise;
    }
    return await originalFetch(url, init);
  }) as typeof fetch;

  const page = await render();
  const loading = () => page.container.querySelector('[data-testid="page-loading"]');
  const answer = (data: unknown) => Response.json({ data });
  const drawn = (): string => page.container.querySelector('[data-testid="wiki-main"]')?.textContent ?? '';
  try {
    // The first read of a fresh window is the frame's cold open: one calm spinner, no shapes and no «Загрузка…» (ALX-3148).
    // The mark draws no word a reader can see: the frame's word is the mark's own for a screen reader, hidden from the page.
    expect(loading()).not.toBeNull();
    expect(loading()?.querySelector('.page-loading-spinner')).not.toBeNull();
    const seen = (loading()?.textContent ?? '').replace(loading()?.querySelector('.ui-visually-hidden')?.textContent ?? '', '');
    expect(seen).toBe('');
    expect(page.container.querySelectorAll('[data-testid="wiki-main"] .ui-skeleton')).toHaveLength(0);
    expect(drawn()).not.toContain('Loading…');
    await act(async () => { pendingBootstrap.resolve(answer({
      bootstrap: { ...bootstrap, templates, recordTemplates: [{ kind: repositoryKind, template: 'code-repository' }] },
      navigation,
    })); });
    await settle();
    expect(loading()).not.toBeNull();
    expect(drawn()).not.toContain('Loading…');

    const file = { id: 'file-id', kind: fileKind, label: 'src/main.ts', path: 'src/main.ts', language: 'TypeScript', lines: 12, bytes: 42, commitCount: 1, lastChange: '2026-11-12T06:53:01.000Z' };
    await act(async () => { pendingPage.resolve(answer({
      s_header: { id: ID, kind: repositoryKind, label: 'Example repository', template: 'code-repository', origin: 'fixture-commit', trail: [] },
      s_facts: { url: 'https://example.com/repo', defaultBranch: 'main', historyShallow: false, contested: [] },
      s_files: { edges: [{ node: file }], pageInfo: { hasNextPage: true, endCursor: 'fixture-cursor' }, totalCount: 1238 },
    })); });
    await settle();
    expect(loading()).toBeNull();
    expect(page.container.querySelector('h1')?.textContent).toBe('Example repository');
    expect(page.container.querySelector('[data-section="facts"]')?.textContent).toContain('main');
    expect(page.container.querySelector('[data-section="files"]')?.textContent).toContain('src/main.ts');
    expect(page.container.querySelector('[data-testid="wiki-error"]')).toBeNull();
    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    await page.close();
    consoleError.mockRestore();
    globalThis.fetch = originalFetch;
    window.history.pushState({}, '', '/');
  }
});

test('a page whose answer is on its way shows the frame\'s one cold mark, and the home stands while a fill runs', async () => {
  window.history.pushState({}, '', `/e/catalogue/${ID}`);
  const pending: ((value: Response) => void)[] = [];
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) {
      // A fill runs: the top bar shows its state, and the frame's one fill control is the indicator.
      const command = path.includes('/api/status') ? { publication: 'published', fill: { state: 'running', runPhase: 'running', runId: 'fill-1' }, filled: true }
        : path.includes('/api/settings') ? { role: readerRole, asked: true, roles: ['analyst', 'everything'] }
          : path.includes('/api/problems') ? { open: 1, closed: 0, dismissed: 0, sections: {} }
            : path.includes('/api/fill-runs') ? { run: { runId: 'fill-1', phase: 'running', publishedUnits: 0, units: [{}, {}], groups: [], events: [], order: [], selected: [] } } : {};
      return new Response(JSON.stringify(command), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    if (body.query.includes('bootstrap')) return new Response(JSON.stringify(answerFor(body.query, body.variables ?? {})));
    if (body.query.includes('products')) return new Response(JSON.stringify({ data: { products: { current: 'shop', products: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    return await new Promise<Response>((resolve) => { pending.push(resolve); });
  }) as typeof fetch;
  const page = await render();
  try {
    expect(pending).toHaveLength(1);
    // The frame and the bar stand; the body holds the frame's one cold mark — a spinner — and no shapes of the page and no
    // «Загрузка…» beside it (ALX-3148, item 1).
    expect(page.container.querySelector('[data-testid="page-loading"]')).not.toBeNull();
    expect(page.container.querySelectorAll('[data-testid="wiki-main"] .ui-skeleton')).toHaveLength(0);
    expect(page.container.querySelector('[data-testid="wiki-main"]')?.textContent).not.toContain('Loading…');
    expect((page.container.querySelector('[data-testid="wiki-main"]')?.children.length ?? 0)).toBeGreaterThan(0);
    expect(page.container.querySelectorAll('[data-testid="fill-entry"], [data-testid="run-indicator"]')).toHaveLength(1);
    expect(page.container.querySelectorAll('[data-testid="run-indicator"]')).toHaveLength(1);
    await act(async () => { pending[0]?.(new Response(JSON.stringify(answerFor('query page', {})))); });
    await settle();
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
    expect(page.container.textContent).toContain('one');
  } finally {
    await page.close();
  }
});

for (const obsoleteError of [false, true]) {
  test(`a superseded page ${obsoleteError ? 'error' : 'answer'} cannot replace the current page`, async () => {
    window.history.pushState({}, '', `/e/catalogue/${ID}`);
    const pending: ((value: Response) => void)[] = [];
    globalThis.fetch = (async (url: string, init?: { body?: string }) => {
      const path = String(url);
      if (!path.endsWith('/graphql')) {
        const command = path.includes('/api/settings')
          ? { role: readerRole, asked: true, roles: ['analyst', 'everything'] }
          : path.includes('/api/problems')
            ? { open: 3, closed: 0, dismissed: 0, sections: { code: 3, documents: 0, wiki: 0 } }
            : path.includes('/api/status') ? { publication: 'published', fill: { state: 'idle' } } : {};
        return new Response(JSON.stringify(command), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
      if (body.query.includes('bootstrap')) return new Response(JSON.stringify(answerFor(body.query, body.variables ?? {})));
      if (body.query.includes('products')) return new Response(JSON.stringify({ data: { products: { current: 'shop', products: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } });
      return await new Promise<Response>((resolve) => { pending.push(resolve); });
    }) as typeof fetch;
    const page = await render();
    try {
      expect(pending).toHaveLength(1);
      await act(async () => {
        window.history.pushState({}, '', `/e/catalogue/00000000-0000-0000-0000-00000000beef`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await settle();
      expect(pending).toHaveLength(2);
      const current = { data: { s_header: { id: 'current', kind: 'catalogue', label: 'Current page' } } };
      await act(async () => { pending[1]?.(new Response(JSON.stringify(current))); });
      await settle();
      expect(page.container.querySelector('h1')?.textContent).toBe('Current page');
      const obsolete = obsoleteError ? { errors: [{ message: 'Obsolete failure' }] } : { data: { s_header: { id: 'old', kind: 'catalogue', label: 'Obsolete page' } } };
      await act(async () => { pending[0]?.(new Response(JSON.stringify(obsolete))); });
      await settle();
      expect(page.container.querySelector('h1')?.textContent).toBe('Current page');
      expect(page.container.textContent).not.toContain('Obsolete failure');
    } finally {
      await page.close();
    }
  });
}

test('a slow page holds the page the reader looks at, and the strip states the wait past the hold (ALX-3148, item 1)', async () => {
  window.history.pushState({}, '', `/e/catalogue/${ID}`);
  const pending: ((value: Response) => void)[] = [];
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) {
      const command = path.includes('/api/settings')
        ? { role: readerRole, asked: true, roles: ['analyst', 'everything'] }
        : path.includes('/api/problems')
          ? { open: 3, closed: 0, dismissed: 0, sections: { code: 3, documents: 0, wiki: 0 } }
          : path.includes('/api/status') ? { publication: 'published', fill: { state: 'idle' } } : {};
      return new Response(JSON.stringify(command), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    if (body.query.includes('bootstrap')) return new Response(JSON.stringify(answerFor(body.query, body.variables ?? {})));
    if (body.query.includes('products')) return new Response(JSON.stringify({ data: { products: { current: 'shop', products: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    return await new Promise<Response>((resolve) => { pending.push(resolve); });
  }) as typeof fetch;
  const page = await render();
  try {
    await act(async () => { pending[0]?.(new Response(JSON.stringify(answerFor('query page', {})))); });
    await settle();
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
    expect(page.container.textContent).toContain('one');
    await act(async () => {
      window.history.pushState({}, '', `/e/catalogue/00000000-0000-0000-0000-00000000beef`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    expect(pending).toHaveLength(2);
    // The answer of the address in front is still walking, and the page the reader looks at stands where it was (ALX-3148,
    // item 1): no shapes, no «Загрузка…», and no strip before the hold has passed.
    expect(page.container.querySelector('[data-testid="page"]')).not.toBeNull();
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
    expect(page.container.querySelector('[data-testid="page-loading"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="page-loading-strip"]')).toBeNull();
    // No loading mark states a word, and no shape of a page stands anywhere in the work area.
    expect(page.container.querySelector('[data-testid="page-loading"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="page-loading-strip"]')).toBeNull();
    expect(page.container.querySelectorAll('[data-testid="wiki-main"] .ui-skeleton')).toHaveLength(0);
    // A hundred milliseconds in, the page still stands and nothing of the frame says a wait.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
    expect(page.container.querySelector('[data-testid="page-loading-strip"]')).toBeNull();
    // Past the hold, the strip states the wait at the top edge of the work area, and the page the reader keeps stands
    // undimmed under it: the verdict keeps the translucent page for the offline state alone, so nothing shifts under the
    // strip when it arrives (ALX-3435, ALX-3440).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); });
    const strip = page.container.querySelector('[data-testid="page-loading-strip"]');
    expect(strip).not.toBeNull();
    // The strip is the kit's indeterminate progress, and its runner is the element the stylesheet dresses
    // (ALX-3440): the numbers of the verdict reach the element that sweeps, not an ancestor of it.
    expect(strip?.getAttribute('role')).toBe('progressbar');
    expect(strip?.querySelector("[data-state='indeterminate']")).not.toBeNull();
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
    expect(page.container.querySelector('[data-testid="page"]')?.hasAttribute('data-waiting')).toBe(false);
    await act(async () => { pending[1]?.(new Response(JSON.stringify({ data: { s_header: { id: 'moved', kind: 'catalogue', label: 'The page moved to' } } }))); });
    await settle();
    // The answer stands: the strip goes with the wait, and the page in front is the one the address names.
    expect(page.container.querySelector('h1')?.textContent).toBe('The page moved to');
    expect(page.container.querySelector('[data-testid="page-loading-strip"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="page"]')?.hasAttribute('data-waiting')).toBe(false);
  } finally {
    await page.close();
  }
});

/**
 * Defect 1 of the review of ALX-3441 (ALX-3440): the frame holds the answer that stands — its data and its context. The
 * ERD names the page's entity through `runtime.subject`, both as the pane's key and as the query's entity, so a subject
 * taken from the address in front reset the picture the reader had open and asked for the next page's entity under the page
 * that still stood.
 */
test('a page that stands is held with its own context, not the address in front (ALX-3440, defect 1)', async () => {
  window.history.pushState({}, '', '/e/a.b/table-a');
  const pending: ((value: Response) => void)[] = [];
  const erd = {
    ...bootstrap,
    templates: [...bootstrap.templates, { name: 'erd-probe', body: ERD_TEMPLATE }],
    recordTemplates: [{ kind: 'a.b', template: 'erd-probe' }],
  };
  const json = (value: unknown): Response => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) return json(commandAnswerFor(path));
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    if (body.query.includes('bootstrap')) return json({ data: { bootstrap: erd, navigation } });
    if (body.query.includes('products')) return json({ data: { products: { current: 'shop', products: [] } } });
    return await new Promise<Response>((resolve) => { pending.push(resolve); });
  }) as typeof fetch;
  const page = await render();
  const frameOf = (): string => page.container.querySelector('[data-testid="archify-pane"] iframe')?.getAttribute('src') ?? '';
  try {
    await act(async () => { pending[0]?.(json({ data: { s_header: { id: 'table-a', kind: 'a.b', label: 'Table A' } } })); });
    await settle();
    expect(page.container.querySelector('h1')?.textContent).toBe('Table A');
    expect(frameOf()).toContain('entity=table-a');
    // The reader opens table B, whose answer walks: the page that stands is still A, and so is the picture it drew.
    await act(async () => {
      window.history.pushState({}, '', '/e/a.b/table-b');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    expect(pending).toHaveLength(2);
    expect(page.container.querySelector('h1')?.textContent).toBe('Table A');
    expect(frameOf()).toContain('entity=table-a');
    expect(diagramReads.some((one) => one.includes('entity=table-b'))).toBe(false);
    // B's answer lands: the page turns over as one, the picture with it.
    await act(async () => { pending[1]?.(json({ data: { s_header: { id: 'table-b', kind: 'a.b', label: 'Table B' } } })); });
    await settle();
    expect(page.container.querySelector('h1')?.textContent).toBe('Table B');
    expect(frameOf()).toContain('entity=table-b');
  } finally {
    await page.close();
  }
});

/**
 * Defect 2 of the same review (ALX-3440): the strip lives exactly while the answer walks. A failure for the address in
 * front is a terminal answer, so the page that stands is no longer on its way anywhere and nothing may say it is.
 */
test('a slow answer that fails takes the strip with it (ALX-3440, defect 2)', async () => {
  window.history.pushState({}, '', `/e/a.b/${ID}`);
  const pending: ((value: Response) => void)[] = [];
  globalThis.fetch = heldGraph(pending);
  const page = await render();
  try {
    await act(async () => { pending[0]?.(new Response(JSON.stringify(answerFor('query page', {})))); });
    await settle();
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
    await act(async () => {
      window.history.pushState({}, '', '/e/a.b/00000000-0000-0000-0000-00000000beef');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    expect(pending).toHaveLength(2);
    // The answer is late, so the strip states the wait over the page that stands.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(page.container.querySelector('[data-testid="page-loading-strip"]')).not.toBeNull();
    // The answer lands as a failure: the wait is over, and the strip goes with it.
    await act(async () => { pending[1]?.(new Response(JSON.stringify({ errors: [{ message: 'the graph refused this table' }] }))); });
    await settle();
    expect(page.container.querySelector('[data-testid="wiki-error"]')?.textContent).toContain('the graph refused this table');
    expect(page.container.querySelector('[data-testid="page-loading-strip"]')).toBeNull();
    // A wait that ended cannot arm itself again: longer than a hold after the failure, the strip stays away.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(page.container.querySelector('[data-testid="page-loading-strip"]')).toBeNull();
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
  } finally {
    await page.close();
  }
});

test('a fast answer that fails never lets the strip stand over the error (ALX-3440, defect 2)', async () => {
  window.history.pushState({}, '', `/e/a.b/${ID}`);
  const pending: ((value: Response) => void)[] = [];
  globalThis.fetch = heldGraph(pending);
  const page = await render();
  try {
    await act(async () => { pending[0]?.(new Response(JSON.stringify(answerFor('query page', {})))); });
    await settle();
    await act(async () => {
      window.history.pushState({}, '', '/e/a.b/00000000-0000-0000-0000-00000000beef');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    // The answer fails inside the hold: no mark of a wait was ever drawn.
    await act(async () => { pending[1]?.(new Response(JSON.stringify({ errors: [{ message: 'the graph refused this table' }] }))); });
    await settle();
    expect(page.container.querySelector('[data-testid="wiki-error"]')?.textContent).toContain('the graph refused this table');
    expect(page.container.querySelector('[data-testid="page-loading-strip"]')).toBeNull();
    // The hold's timer never arms itself after the failure: the strip does not appear later either.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(page.container.querySelector('[data-testid="page-loading-strip"]')).toBeNull();
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
  } finally {
    await page.close();
  }
});

/** The frame's command reads, for a case that answers the graph itself. */
function commandAnswerFor(path: string): Record<string, unknown> {
  return path.includes('/api/settings')
    ? { role: 'everything', asked: true, roles: ['everything'] }
    : path.includes('/api/problems')
      ? { open: 0, closed: 0, dismissed: 0, sections: {} }
      : path.includes('/api/status') ? { publication: 'published', fill: { state: 'idle' } }
        : path.includes('/api/fill-plans') ? { order: [], kinds: [], catalogue: [], requiresAgent: false, unproduced: [] } : {};
}

/** The graph an app reads when a case holds the page's own answer back: the frame's reads answer, the page's wait. */
function heldGraph(pending: ((value: Response) => void)[]): typeof fetch {
  return (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) {
      return new Response(JSON.stringify(commandAnswerFor(path)), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    requests.push({ query: body.query, variables: body.variables ?? {} });
    if (body.query.includes('bootstrap')) return new Response(JSON.stringify(answerFor(body.query, body.variables ?? {})));
    if (body.query.includes('products')) return new Response(JSON.stringify({ data: { products: { current: 'shop', products: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    return await new Promise<Response>((resolve) => { pending.push(resolve); });
  }) as unknown as typeof fetch;
}

test('a change notice never re-asks the page the reader left while the page in front walks (ALX-2621)', async () => {
  CaseSource.all.length = 0;
  (globalThis as { EventSource?: unknown }).EventSource = CaseSource as unknown as typeof EventSource;
  window.history.pushState({}, '', `/e/a.b/${ID}`);
  const pending: ((value: Response) => void)[] = [];
  globalThis.fetch = heldGraph(pending);
  /** The page's own operation: the frame's reads are neither the page nor its notice's reload. */
  const pageOperations = (): number => requests.filter((one) => one.query.includes('s_header')).length;
  const page = await render();
  try {
    await act(async () => { pending[0]?.(new Response(JSON.stringify(answerFor('query page', {})))); });
    await settle();
    expect(pageOperations()).toBe(1);
    // The reader moves on, and the next page's answer walks.
    await act(async () => {
      window.history.pushState({}, '', '/e/a.b/00000000-0000-0000-0000-00000000beef');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    expect(pending).toHaveLength(2);
    // A fact notice lands between the request and its answer: the page in front is the one whose answer walks, so the
    // notice has nothing to re-ask and must not re-ask the page the reader left — that request would drop this answer
    // and its own address lies elsewhere, leaving the page on its shapes for good (ALX-2621, finding 1).
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '2', catalogue: 'c1', fact: 'f2', run: 'r1', facts: 1 })); });
    await settle();
    expect(pageOperations()).toBe(2);
    // The page the reader looks at stands while the next answer walks (ALX-3148, item 1): no shapes, no «Загрузка…».
    expect(page.container.querySelector('[data-testid="page-loading"]')).toBeNull();
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
    await act(async () => { pending[1]?.(new Response(JSON.stringify({ data: { s_header: { id: 'moved', kind: 'a.b', label: 'The page in front' } } }))); });
    await settle();
    expect(page.container.querySelector('h1')?.textContent).toBe('The page in front');
  } finally {
    await page.close();
  }
});

test('the failure of a page the reader left says nothing on the page in front (ALX-2621)', async () => {
  window.history.pushState({}, '', `/e/a.b/${ID}`);
  const pending: ((value: Response) => void)[] = [];
  globalThis.fetch = heldGraph(pending);
  const page = await render();
  try {
    // The page in front answers with a refusal: the frame states it over that page.
    await act(async () => { pending[0]?.(new Response(JSON.stringify({ errors: [{ message: 'the graph refused this page' }] }))); });
    await settle();
    expect(page.container.querySelector('[data-testid="wiki-error"]')?.textContent).toContain('the graph refused this page');
    // The reader moves on while the next answer walks: the refusal belongs to the address it was asked for, so the page
    // in front shows its shapes instead of that error (ALX-2621, finding 1).
    await act(async () => {
      window.history.pushState({}, '', '/e/a.b/00000000-0000-0000-0000-00000000beef');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settle();
    expect(page.container.querySelector('[data-testid="wiki-error"]')).toBeNull();
    // No page ever stood for the refused address, so the frame's cold mark stands for the address in front: one spinner, and
    // no shapes and no «Загрузка…» beside it (ALX-3148, item 1).
    expect(page.container.querySelector('[data-testid="page-loading"]')).not.toBeNull();
    expect(page.container.querySelector('[data-testid="wiki-main"]')?.textContent).not.toContain('Loading…');
    await act(async () => { pending[1]?.(new Response(JSON.stringify({ data: { s_header: { id: 'next', kind: 'a.b', label: 'The next page' } } }))); });
    await settle();
    expect(page.container.querySelector('h1')?.textContent).toBe('The next page');
  } finally {
    await page.close();
  }
});

test('the toolbar keeps brand and product home links and controls desktop navigation', async () => {
  const page = await render();
  try {
    const brand = page.container.querySelector('[data-testid="nav-brand"]');
    expect(brand?.tagName).toBe('A');
    expect(brand?.querySelector('strong')?.textContent).toBe('madarch');
    const product = page.container.querySelector('[data-testid="product-selector"]') as HTMLAnchorElement | null;
    expect(product?.tagName).toBe('A');
    expect(product?.getAttribute('href')).toBe('/');
    expect(product?.querySelector('svg')).toBeNull();
    expect(product?.querySelector('[data-status="ready"]')?.getAttribute('aria-label')).toBe('Wiki available');

    const sidebar = page.container.querySelector('#app-nav') as HTMLElement;
    const collapse = page.container.querySelector('[aria-controls="app-nav"]') as HTMLButtonElement;
    expect(collapse.getAttribute('aria-expanded')).toBe('true');
    expect(sidebar.hidden).toBe(false);
    await act(async () => { collapse.click(); });
    expect(collapse.getAttribute('aria-expanded')).toBe('false');
    expect(sidebar.hidden).toBe(true);
    await act(async () => { collapse.click(); });
    expect(sidebar.hidden).toBe(false);
  } finally { await page.close(); }
});

test('a cold product opening waits for catalogue readiness before reading its graph and commands', async () => {
  let publication: 'pending' | 'failed' | 'published' = 'pending';
  const reads: string[] = [];
  const errors: number[] = [];
  const real = globalThis.fetch;
  const consoleError = spyOn(console, 'error').mockImplementation(() => undefined);
  (globalThis as { fetch: typeof fetch }).fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    reads.push(path);
    if (path.endsWith('/api/status')) return Response.json({ publication, fill: { state: 'idle' }, ...(publication === 'failed' ? { publicationMessage: 'bad schema' } : {}) });
    if (publication !== 'published' && ['/graphql', '/api/problems', '/api/settings'].some((route) => path.endsWith(route))) {
      errors.push(503);
      return Response.json({ publication, message: 'catalogue unavailable' }, { status: 503 });
    }
    const response = await real(url, init);
    if (response.status >= 400) errors.push(response.status);
    return response;
  }) as unknown as typeof fetch;
  window.history.pushState({}, '', `/products/shop/e/catalogue/${ID}`);
  const page = await render();
  try {
    const note = page.container.querySelector('[data-publication="pending"]');
    expect(note?.getAttribute('role')).toBe('status');
    expect(note?.textContent).toContain('Publishing the catalogue. Please wait.');
    expect(page.container.querySelector('[data-testid="wiki-error"]')).toBeNull();
    expect(reads[0]).toBe('/products/shop/api/status');
    expect(reads.some((path) => path.endsWith('/graphql'))).toBe(false);
    publication = 'failed';
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1100)); });
    expect(page.container.querySelector('[data-publication="failed"]')?.textContent).toContain('bad schema');
    expect(reads.some((path) => path.endsWith('/graphql'))).toBe(false);
    publication = 'published';
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5100)); });
    expect(page.container.querySelector('[data-testid="wiki-app"]')).not.toBeNull();
    expect(page.container.querySelector('[data-publication]')).toBeNull();
    expect(page.container.querySelector('h1')?.textContent).toBe('A kind');
    expect(errors).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    (globalThis as { fetch: typeof fetch }).fetch = real;
    consoleError.mockRestore();
    await page.close();
    window.history.pushState({}, '', '/');
  }
}, 10_000);

test('a filter stands on the path it was pressed at and keeps the reader parameters (ALX-3122)', async () => {
  cataloguePage = 'graph';
  // The address a reader arrived at: a language of their own, on the catalogue in selection mode.
  window.history.pushState({}, '', '/p/catalogue?lang=ru');
  const page = await render();
  const type = async (search: HTMLInputElement, value: string): Promise<void> => {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(search, value);
      search.dispatchEvent(new Event('input', { bubbles: true }));
      search.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
  };
  try {
    const asked = pageReads().length;
    const search = page.container.querySelector<HTMLInputElement>('[data-testid="catalogue-search"]')!;
    await act(async () => { search.focus(); });
    await type(search, 'A');
    // A parameter the slice does not own is the address's, not a filter's to drop.
    expect(new URLSearchParams(window.location.search).get('lang')).toBe('ru');
    expect(new URLSearchParams(window.location.search).get('q')).toBe('A');
    expect(document.activeElement).toBe(search);
    expect(pageReads()).toHaveLength(asked);
  } finally {
    await page.close();
  }
});

test('a page names its tab, the document names the page, and a control press opens the page in a tab of its own', async () => {
  window.history.pushState({}, '', `/e/catalogue/${ID}`);
  const page = await render();
  try {
    const tabs = (): Element[] => [...page.container.querySelectorAll('[data-testid="tab"]')];
    expect(tabs().map((tab) => tab.textContent)).toEqual(['A kind']);
    expect(tabs()[0]?.getAttribute('data-active')).toBe('true');
    expect(document.title).toBe('A kind — Madarch — knowledge wiki');
    // A row of the page's table is an entity's link; a control press opens it in a tab of its own, beside this one.
    const row = page.container.querySelector('[data-testid="page"] a[href="/e/a.b/one-id"]') as HTMLAnchorElement | null;
    expect(row).not.toBeNull();
    await act(async () => { row?.dispatchEvent(new MouseEvent('click', { button: 0, ctrlKey: true, bubbles: true, cancelable: true })); });
    for (let at = 0; at < 10; at += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(tabs()).toHaveLength(2);
    expect(tabs().map((tab) => tab.getAttribute('data-active'))).toEqual(['false', 'true']);
    expect(requests.some((one) => one.variables['id'] === 'one-id')).toBe(true);
    expect(document.title).toBe('A kind — Madarch — knowledge wiki');
    // A press on the first tab brings its page back.
    await act(async () => { (page.container.querySelectorAll('[data-testid="tab-trigger"]')[0] as HTMLButtonElement).click(); });
    await settle();
    expect(window.location.pathname).toBe(`/e/catalogue/${ID}`);
    expect(document.title).toBe('A kind — Madarch — knowledge wiki');
    // And closing the second tab leaves this one alone.
    await act(async () => { (page.container.querySelectorAll('[data-testid="tab-close"]')[0] as HTMLButtonElement).click(); });
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0]?.textContent).toBe('A kind');
  } finally {
    await page.close();
  }
}, 10_000);

/** The stream a case opens: its listeners, and the notices it hands them. */
class CaseSource {
  static readonly all: CaseSource[] = [];
  private readonly listeners: ((event: MessageEvent<string>) => void)[] = [];
  constructor() { CaseSource.all.push(this); }
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void { if (type === 'change') this.listeners.push(listener); }
  private closed = false;
  close(): void { this.closed = true; }
  emit(data: string): void { if (!this.closed) for (const listener of this.listeners) listener({ data } as MessageEvent<string>); }
}

test('a fact notice reads the page whatever kinds it names', async () => {
  CaseSource.all.length = 0;
  (globalThis as { EventSource?: unknown }).EventSource = CaseSource as unknown as typeof EventSource;
  (globalThis as { fetch: typeof fetch }).fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) {
      const command = path.includes('/api/settings')
        ? { role: 'everything', asked: true, roles: ['everything'] }
        : path.includes('/api/problems') ? { open: 0, closed: 0, dismissed: 0, sections: {} }
          : path.includes('/api/status') ? { publication: 'published', fill: { state: 'idle' } }
            : path.includes('/api/fill-plans') ? { order: [], kinds: [], catalogue: [], requiresAgent: false, unproduced: [] } : {};
      return new Response(JSON.stringify(command), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    requests.push({ query: body.query, variables: body.variables ?? {} });
    return new Response(JSON.stringify(answerFor(body.query, body.variables ?? {})), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  /** The page's own operation: the frame's navigation read is not the page, and neither is its bootstrap. */
  const pageOperations = (): number => requests.filter((one) => one.query.includes('s_header')).length;
  window.history.pushState({}, '', `/e/a.b/${ID}`);
  const page = await render();
  try {
    expect(pageOperations()).toBe(1);
    // The opening notice names the revisions the page reads on its own mount: it is not a change.
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '1', catalogue: 'c1', fact: 'f1', run: 'r1' })); });
    await settle();
    expect(pageOperations()).toBe(1);
    // The kinds are what the frame highlights, never what the whole scope stands for (the review of ALX-2200, finding 5):
    // commits coalesced into one notice may have written kinds nobody named, so the page reads again.
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '2', catalogue: 'c1', fact: 'f2', run: 'r1', kinds: ['other.kind'], facts: 1 })); });
    await settle();
    expect(pageOperations()).toBe(2);
  } finally {
    await page.close();
  }
});

/**
 * A retained citation is a page of a file, and the frame says which file (ALX-3119): the tab and the browser's own title
 * read the file's name from the address the citation stands at, because the template draws no header to name the page.
 */
test('a retained citation names its file in the wiki tab and in the document', async () => {
  const SOURCE_EVIDENCE_TEMPLATE = readFileSync(new URL('../../../catalog/templates/pages/source-evidence.yaml', import.meta.url), 'utf8');
  const citationBootstrap = { ...bootstrap, templates: [...bootstrap.templates, { name: 'source-evidence', body: SOURCE_EVIDENCE_TEMPLATE }] };
  (globalThis as { fetch: typeof fetch }).fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) {
      const command = path.includes('/api/settings')
        ? { role: 'everything', asked: true, roles: ['everything'] }
        : path.includes('/api/problems') ? { open: 0, closed: 0, dismissed: 0, sections: {} }
          : path.includes('/api/status') ? { publication: 'published', fill: { state: 'idle' } }
            : path.includes('/api/fill-plans') ? { order: [], kinds: [], catalogue: [], requiresAgent: false, unproduced: [] } : {};
      return new Response(JSON.stringify(command), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    requests.push({ query: body.query, variables: body.variables ?? {} });
    if (body.query.includes('bootstrap')) return Response.json({ data: { bootstrap: citationBootstrap, navigation } });
    if (body.query.includes('products')) return Response.json({ data: { products: { current: 'shop', products: [] } } });
    if (body.query.includes('RetainedCitation')) {
      const held = body.variables ?? {};
      return Response.json({ data: {
        file: { id: ID },
        // A schema file the highlighter's own grammar set carries no word for: this case is about the page's name.
        source: { text: 'type Account { id: ID! }\n', blob: 'blob-one', language: null, lines: 40, binary: false, from: Number(held['from'] ?? 1), complete: false, next: null },
      } });
    }
    return Response.json(answerFor(body.query, body.variables ?? {}));
  }) as unknown as typeof fetch;
  // A citation's target is a UUID, and the address binds the lines the citation holds.
  const evidence = '00000000-0000-4000-8000-000000000000';
  const opened: { tab: string | null; title: string }[] = [];
  for (const citation of [
    { path: 'src/adapters/schemas/graph-definition.graphql', line: 72, end: 77 },
    { path: 'src/store/database.graphql', line: 12, end: 14 },
  ]) {
    window.history.pushState({}, '', `/p/source-evidence?repo=madarch&path=${encodeURIComponent(citation.path)}&line=${String(citation.line)}&end=${String(citation.end)}&evidenceTarget=${evidence}`);
    const page = await render();
    try {
      for (let at = 0; at < 40 && page.container.querySelector('[data-testid="source-file-name"]') === null; at += 1) {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      }
      expect(page.container.querySelector('[data-testid="source-file-name"]')?.textContent).toBe(citation.path.split('/').at(-1));
      opened.push({ tab: page.container.querySelector('[data-testid="tab"][data-active="true"]')?.textContent ?? null, title: document.title });
    } finally {
      await page.close();
    }
  }
  expect(opened.map((one) => one.tab)).toEqual(['graph-definition.graphql', 'database.graphql']);
  expect(opened.map((one) => one.title)).toEqual([
    'graph-definition.graphql — Madarch — knowledge wiki',
    'database.graphql — Madarch — knowledge wiki',
  ]);
});

test('a run notice on a page whose sections ask the graph nothing sends no empty operation', async () => {
  CaseSource.all.length = 0;
  (globalThis as { EventSource?: unknown }).EventSource = CaseSource as unknown as typeof EventSource;
  const RUN_TEMPLATE = `template: run
variables:
  run:
    type: String
    required: true
sections:
  - id: run
    component: run
    params:
      runVariable: run
`;
  const runBootstrap = { ...bootstrap, templates: [{ name: 'probe', body: TEMPLATE }, { name: 'run', body: RUN_TEMPLATE }] };
  let runs = 0;
  (globalThis as { fetch: typeof fetch }).fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) {
      const command = path.includes('/api/settings')
        ? { role: 'everything', asked: true, roles: ['everything'] }
        : path.includes('/api/problems') ? { open: 0, closed: 0, dismissed: 0, sections: {} }
          : path.includes('/api/status') ? { publication: 'published', fill: { state: 'idle' } }
            : path.includes('/api/fill-runs') ? (runs += 1, { run: null })
              : path.includes('/api/fill-plans') ? { order: [], kinds: [], catalogue: [], requiresAgent: false, unproduced: [] } : {};
      return new Response(JSON.stringify(command), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    requests.push({ query: body.query, variables: body.variables ?? {} });
    if (body.query.includes('bootstrap')) return new Response(JSON.stringify({ data: { bootstrap: runBootstrap, navigation } }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (body.query.includes('products')) return new Response(JSON.stringify({ data: { products: { current: 'shop', products: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify(answerFor(body.query, body.variables ?? {})), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  window.history.pushState({}, '', '/p/run?run=fixture-run');
  const page = await render();
  try {
    // The run's page is drawn from its own command reads: the frame sends no operation for it.
    expect(pageReads()).toHaveLength(0);
    expect(runs).toBeGreaterThan(0);
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '1', catalogue: 'c1', fact: 'f1', run: 'r1' })); });
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '2', catalogue: 'c1', fact: 'f1', run: 'r2' })); });
    await settle();
    // A run notice does not ask the graph an empty operation (the review of ALX-2200, finding 4): the page's own section
    // reads the run again, and no request stands beside it.
    expect(requests.filter((one) => one.query.trim() === '')).toHaveLength(0);
    expect(pageReads()).toHaveLength(0);
  } finally {
    await page.close();
  }
});

/** The opening notice names the revisions the page already read: it is not a change, and the next one is. */
async function openStream(notice: Record<string, unknown> = { revision: '1', catalogue: 'c1', fact: 'f1', run: 'r1' }): Promise<void> {
  await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify(notice)); });
  await settle();
}

/**
 * A notice that reads the frame again (ALX-3461): the catalogue moved, so the frame's bootstrap is read again and the page
 * is composed once more. The page is the one the reader stands on, so its own state — the filter it holds, its sort, its
 * page — is the reader's, and the template's variables never reset it: the files table keeps its `records_where` while the
 * field states the same words.
 */
test('a notice that reads the frame again keeps the files table\'s own filter (ALX-3461)', async () => {
  CaseSource.all.length = 0;
  catalogueTemplateName = 'catalogue-code-file';
  cataloguePage = 'kind';
  window.history.pushState({}, '', `/e/catalogue/${ID}?view=records`);
  (globalThis as { EventSource?: unknown }).EventSource = CaseSource as unknown as typeof EventSource;
  const page = await render();
  try {
    const facet = page.container.querySelector<HTMLButtonElement>('[data-testid="table-facet-language"]');
    expect(facet).not.toBeNull();
    await act(async () => {
      facet?.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
      facet?.click();
    });
    const tsOption = document.querySelector<HTMLElement>('[data-testid="table-facet-language-v:typescript"]');
    expect(tsOption).not.toBeNull();
    await act(async () => { tsOption?.click(); });
    await settle();
    expect(pageReads().at(-1)?.variables['records_where']).toEqual({ language: { _eq: 'typescript' } });
    await openStream();
    // The catalogue moved: the frame reads its bootstrap and the page is composed again, with the page's own filter.
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '2', structure: true })); });
    await settle();
    expect(pageReads().at(-1)?.variables['records_where']).toEqual({ language: { _eq: 'typescript' } });
    expect(page.container.querySelector('[data-testid="table-facet-language"]')?.textContent).toContain('typescript');
    expect(page.container.querySelector('[data-testid="table-clear"]')).not.toBeNull();
  } finally {
    await page.close();
  }
});

/**
 * The kinds a page draws are the ones its sections' queries name too (ALX-3461): the ERD of a database draws the tables and
 * columns of the schema, which the page's own answer may never hold. A notice that moved one of them redraws the picture,
 * and one that moved a kind the page's sections never name does not.
 */
test('a diagram redraws for a kind its section names, even when the page holds none of it (ALX-3461)', async () => {
  CaseSource.all.length = 0;
  window.history.pushState({}, '', '/e/a.b/table-a');
  const sheets = { kind: 'quill.file', one: 'Quill file', many: 'Quill files', definition: null, taken: true, authored: false, group: 'code', nav: null, count: 2, entryId: 'e1', purpose: null, audience: null };
  const quill = {
    ...bootstrap,
    templates: [...bootstrap.templates, { name: 'quill', body: QUILL_TEMPLATE }],
    recordTemplates: [{ kind: 'a.b', template: 'quill' }],
  };
  const nav = { ...navigation, kinds: [...navigation.kinds, sheets] };
  const json = (value: unknown): Response => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) return json(commandAnswerFor(path));
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    if (body.query.includes('bootstrap')) return json({ data: { bootstrap: quill, navigation: nav } });
    if (body.query.includes('products')) return json({ data: { products: { current: 'shop', products: [] } } });
    if (body.query.includes('navigation')) return json({ data: { navigation: nav } });
    // The page's own sections read a header alone: no table of the schema stands in its answer.
    return json({ data: { s_header: { id: 'table-a', kind: 'a.b', label: 'Table A' } } });
  }) as typeof fetch;
  (globalThis as { EventSource?: unknown }).EventSource = CaseSource as unknown as typeof EventSource;
  const page = await render();
  try {
    expect(diagramReads).toHaveLength(1);
    const diagram = page.container.querySelector('[data-testid="projected-diagram"]');
    expect(diagram).not.toBeNull();
    await openStream();
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '2', catalogue: 'c1', fact: 'f2', run: 'r1', kinds: ['quill.file'], facts: 3 })); });
    await settle();
    expect(diagramReads).toHaveLength(2);
    expect(page.container.querySelector('[data-testid="projected-diagram"]') === diagram).toBe(true);
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '3', catalogue: 'c1', fact: 'f3', run: 'r1', kinds: ['quill.other'], facts: 5 })); });
    await settle();
    expect(diagramReads).toHaveLength(2);
  } finally {
    await page.close();
  }
});

/**
 * A kind the page states only inside a relation its sections exclude is no input of its picture (the review of ALX-3478,
 * finding 2): the mentions block of a database excludes `code.trigger-table`, and a page that names `code.trigger` there
 * reads nothing of it — so a trigger's publication asks no ERD again. The picture's own query is what its dependencies are
 * read from, whole names only: `quill.sheet` is no name of `quill.sheet-list`.
 */
test('a kind named only in an excluded relation redraws no diagram (ALX-3478)', async () => {
  CaseSource.all.length = 0;
  window.history.pushState({}, '', '/e/a.b/table-a');
  // The product declares the kind the mentions block excludes, so the page states its name — and still reads nothing of it.
  const sheet = { kind: 'quill.sheet', one: 'Quill sheet', many: 'Quill sheets', definition: null, taken: true, authored: false, group: 'code', nav: null, count: 1, entryId: 'e2', purpose: null, audience: null };
  const nav = { ...navigation, kinds: [...navigation.kinds, sheet] };
  const quill = {
    ...bootstrap,
    templates: [...bootstrap.templates, { name: 'quill', body: QUILL_TEMPLATE }],
    recordTemplates: [{ kind: 'a.b', template: 'quill' }],
  };
  const json = (value: unknown): Response => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) return json(commandAnswerFor(path));
    const body = JSON.parse(init?.body ?? '{}') as { query: string };
    if (body.query.includes('bootstrap')) return json({ data: { bootstrap: quill, navigation: nav } });
    if (body.query.includes('products')) return json({ data: { products: { current: 'shop', products: [] } } });
    if (body.query.includes('navigation')) return json({ data: { navigation: nav } });
    return json({ data: { s_header: { id: 'table-a', kind: 'a.b', label: 'Table A' } } });
  }) as typeof fetch;
  (globalThis as { EventSource?: unknown }).EventSource = CaseSource as unknown as typeof EventSource;
  const page = await render();
  try {
    expect(diagramReads).toHaveLength(1);
    await openStream();
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '2', catalogue: 'c1', fact: 'f2', run: 'r1', kinds: ['quill.sheet'], facts: 4 })); });
    await settle();
    expect(diagramReads).toHaveLength(1);
  } finally {
    await page.close();
  }
});

/**
 * A list of kinds is the whole movement only when the notice states the fact revision it read them at (the review of
 * ALX-3478, finding 1): a notice that names kinds without it may have moved facts it does not name, so the page — whose own
 * data is read again for it — does not leave its picture on the older graph. The test joins both halves: a partial list and a
 * page read again, and the picture is drawn once more.
 */
test('a notice whose kinds are not the whole movement redraws the diagram (ALX-3478)', async () => {
  CaseSource.all.length = 0;
  window.history.pushState({}, '', '/e/a.b/table-a');
  let header = 'Table A';
  let reads = 0;
  const erd = {
    ...bootstrap,
    templates: [...bootstrap.templates, { name: 'erd-probe', body: ERD_TEMPLATE }],
    recordTemplates: [{ kind: 'a.b', template: 'erd-probe' }],
  };
  const json = (value: unknown): Response => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) return json(commandAnswerFor(path));
    const body = JSON.parse(init?.body ?? '{}') as { query: string };
    if (body.query.includes('bootstrap')) return json({ data: { bootstrap: erd, navigation } });
    if (body.query.includes('products')) return json({ data: { products: { current: 'shop', products: [] } } });
    if (body.query.includes('navigation')) return json({ data: { navigation } });
    reads += 1;
    return json({ data: { s_header: { id: 'table-a', kind: 'a.b', label: header } } });
  }) as typeof fetch;
  (globalThis as { EventSource?: unknown }).EventSource = CaseSource as unknown as typeof EventSource;
  const page = await render();
  try {
    expect(diagramReads).toHaveLength(1);
    await openStream();
    // The movement changed a column of the page's own schema, and named only another kind: the notice states no fact
    // revision, so nothing proves the list whole.
    const before = reads;
    header = 'Table A with its column';
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '2', kinds: ['quill.file'], facts: 3 })); });
    await settle();
    // The page's own data is read again, and the picture is drawn with it: a list that does not account for the movement
    // leaves nothing proven, so the picture is never left on the older graph.
    expect(reads).toBeGreaterThan(before);
    expect(diagramReads).toHaveLength(2);
  } finally {
    await page.close();
  }
});

/**
 * The picture a page draws (ALX-3461): an ERD is composed from the graph's own revision, so a notice that moved a kind the
 * page does not show redraws nothing — a file's change is no reason to ask the database's diagram again, about 249 KB a
 * time. A notice that moved a kind the page shows does redraw it.
 */
test('a notice of a kind the page does not show redraws no diagram (ALX-3461)', async () => {
  CaseSource.all.length = 0;
  window.history.pushState({}, '', '/e/a.b/table-a');
  const erd = {
    ...bootstrap,
    templates: [...bootstrap.templates, { name: 'erd-probe', body: ERD_TEMPLATE }],
    recordTemplates: [{ kind: 'a.b', template: 'erd-probe' }],
  };
  const json = (value: unknown): Response => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    const path = String(url);
    if (!path.endsWith('/graphql')) return json(commandAnswerFor(path));
    const body = JSON.parse(init?.body ?? '{}') as { query: string; variables?: Record<string, unknown> };
    if (body.query.includes('bootstrap')) return json({ data: { bootstrap: erd, navigation } });
    if (body.query.includes('products')) return json({ data: { products: { current: 'shop', products: [] } } });
    if (body.query.includes('navigation')) return json({ data: { navigation } });
    return json({ data: { s_header: { id: 'table-a', kind: 'a.b', label: 'Table A' } } });
  }) as typeof fetch;
  (globalThis as { EventSource?: unknown }).EventSource = CaseSource as unknown as typeof EventSource;
  const page = await render();
  try {
    expect(diagramReads).toHaveLength(1);
    await openStream();
    // A file moved: the page holds no such kind, so the picture it draws did not change.
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '2', catalogue: 'c1', fact: 'f2', run: 'r1', kinds: ['other.kind'], facts: 4 })); });
    await settle();
    expect(diagramReads).toHaveLength(1);
    // A table of this very page moved: the picture is drawn again.
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '3', catalogue: 'c1', fact: 'f3', run: 'r1', kinds: ['a.b'], facts: 2 })); });
    await settle();
    expect(diagramReads).toHaveLength(2);
  } finally {
    await page.close();
  }
});

test('the opening snapshot precedes the first page read, and mixed notices coalesce while it refreshes', async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  window.history.pushState({}, '', '/');
  const read = globalThis.fetch;
  const releases: (() => void)[] = [];
  let label = 'Home before subscription';
  let delay = false;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const query = JSON.parse(typeof init?.body === 'string' ? init.body : '{}').query as string | undefined;
    if (query?.includes('bootstrap')) {
      const response = await read(url, init);
      const answer = await response.json() as { data: { bootstrap: { home: unknown; templates: { name: string; body: string }[] } } };
      answer.data.bootstrap.home = { id: ID, kind: 'a.b', template: 'home-probe' };
      answer.data.bootstrap.templates.push({ name: 'home-probe', body: `template: home-probe
sections:
  - id: header
    component: header
    'on': root
    query: |
      home { id label }
    params:
      titlePath: label
` });
      return Response.json(answer);
    }
    if (query?.includes('s_header') !== true) return read(url, init);
    await read(url, init);
    const answer = Response.json({ data: { s_header: { id: ID, label } } });
    if (delay) await new Promise<void>(resolve => releases.push(resolve));
    return answer;
  }) as typeof fetch;
  const operations = () => pageReads().filter(one => one.query.includes('s_header'));
  const page = await render(false);
  try {
    expect(CaseSource.all).toHaveLength(1);
    expect(operations()).toHaveLength(0);
    label = 'Home published before subscription';
    await openStream();
    expect(page.container.textContent).toContain(label);
    expect(operations()).toHaveLength(1);
    const oldRequest = operations()[0];
    await openStream({ revision: '2', run: 'r2' });
    expect(operations()).toHaveLength(1);
    const shell = page.container.querySelector<HTMLElement>('[data-testid="shell-content"]')!;
    const content = page.container.querySelector('[data-testid="page-content"]');
    shell.scrollTop = 123;
    delay = true;
    await openStream({ revision: '3', fact: 'f2', run: 'r3' });
    for (let revision = 4; revision <= 6; revision += 1) {
      await openStream({ revision: String(revision), fact: 'f' + revision, run: 'r' + revision });
    }
    expect(operations()).toHaveLength(2);
    expect(releases).toHaveLength(1);
    expect(page.container.textContent).toContain(label);
    expect(page.container.querySelector('[data-testid="page-loading-strip"]')).toBeNull();
    label = 'Home updated in place';
    delay = false;
    await act(async () => { releases.shift()?.(); });
    await settle();
    expect(operations()).toHaveLength(3);
    expect(operations().at(-1)).toEqual(oldRequest);
    expect(page.container.textContent).toContain(label);
    expect(page.container.querySelector('[data-testid="page-content"]')).toBe(content);
    expect(shell.scrollTop).toBe(123);
  } finally {
    for (const release of releases) release();
    await page.close();
  }
});

test('an entity keeps its focus and its last answer through a failed refresh, then falls back on withdrawal', async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  window.history.pushState({}, '', `/e/a.b/${ID}`);
  const fetchPage = globalThis.fetch;
  let outcome: 'normal' | 'error' | 'withdrawn' = 'normal';
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const response = await fetchPage(url, init);
    const query = JSON.parse(typeof init?.body === 'string' ? init.body : '{}').query as string | undefined;
    if (query?.includes('s_header') !== true || outcome === 'normal') return response;
    return outcome === 'error'
      ? Response.json({ errors: [{ message: 'fixture refresh failed' }] })
      : Response.json({ data: { s_header: null, s_records: null } });
  }) as typeof fetch;
  const page = await render();
  try {
    const operations = () => pageReads().filter(one => one.query.includes('s_header'));
    const first = operations()[0]!;
    const button = page.container.querySelector<HTMLButtonElement>('main [aria-label="Next page"]')!;
    expect(button).not.toBeNull();
    button.focus();
    await openStream({ revision: '2', run: 'r2' });
    expect(operations()).toEqual([first]);

    outcome = 'error';
    await openStream({ revision: '3', fact: 'f2', kinds: ['related.kind'] });
    expect(operations()).toEqual([first, first]);
    expect(page.container.querySelector('main h1')?.textContent).toBe('A kind');
    expect(page.container.querySelector('[data-testid="connection-banner"]')?.textContent).toContain('could not be updated');
    expect(document.activeElement === button).toBe(true);

    outcome = 'normal';
    await openStream({ revision: '4', fact: 'f3' });
    expect(document.activeElement === button).toBe(true);
    expect(page.container.querySelector('[data-testid="connection-banner"]')).toBeNull();

    outcome = 'withdrawn';
    await openStream({ revision: '5', fact: 'f4' });
    expect(page.container.textContent).toContain('The entity was not returned.');
    expect(document.activeElement === page.container.querySelector('main')).toBe(true);
  } finally {
    await page.close();
  }
});

test('a failed navigation refresh survives a page success and retries on recovery', async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  window.history.pushState({}, '', `/e/a.b/${ID}`);
  const fetchPage = globalThis.fetch;
  let navigationReads = 0;
  let outcome: 'error' | 'success' = 'error';
  let release: (() => void) | undefined;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const query = JSON.parse(typeof init?.body === 'string' ? init.body : '{}').query as string | undefined;
    if (query?.includes('query Navigation') !== true) return fetchPage(url, init);
    navigationReads += 1;
    if (outcome === 'error') return Response.json({ errors: [{ message: 'fixture navigation refresh failed' }] });
    if (navigationReads === 4) await new Promise<void>(resolve => { release = resolve; });
    return Response.json({ data: { navigation: { ...navigation, kinds: [{ ...navigation.kinds[0], count: 7 }] } } });
  }) as typeof fetch;
  const page = await render();
  const banner = () => page.container.querySelector('[data-testid="connection-banner"]');
  try {
    await openStream({ revision: '2', fact: 'f2' });
    expect(banner()?.getAttribute('data-state')).toBe('refresh-failed');
    outcome = 'success';
    await openStream({ revision: '3', fact: 'f3' });
    expect(banner()).toBeNull();

    outcome = 'error';
    await openStream({ revision: '4', fact: 'f4' });
    outcome = 'success';
    await act(async () => {
      reportOffline('offline', { stream: true });
      reportOnline({ revalidate: false });
    });
    await settle();
    expect(navigationReads).toBe(4);
    expect(banner()?.getAttribute('data-state')).toBe('refresh-failed');
    expect(banner()?.textContent).toContain('could not be updated');
    await act(async () => { release?.(); });
    await settle();
    expect(banner()?.getAttribute('data-state')).toBe('restored');
  } finally {
    release?.();
    await page.close();
  }
});

test('a fact notice keeps the queued pagination read in the foreground', async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  window.history.pushState({}, '', `/e/a.b/${ID}`);
  const fetchPage = globalThis.fetch;
  let held = false;
  let release: (() => void) | undefined;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const response = await fetchPage(url, init);
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      query?: string; variables?: Record<string, unknown>;
    };
    if (body.query?.includes('s_header') !== true || !held) return response;
    if (body.variables?.['records_after'] !== undefined) {
      return Response.json({ errors: [{ message: 'fixture pagination failed' }] });
    }
    await new Promise<void>(resolve => { release = resolve; });
    return response;
  }) as typeof fetch;
  const page = await render();
  try {
    held = true;
    await openStream({ revision: '2', fact: 'f2' });
    const next = page.container.querySelector<HTMLButtonElement>('main [aria-label="Next page"]')!;
    expect(next.disabled).toBe(false);
    await act(async () => { next.click(); });
    await openStream({ revision: '3', fact: 'f3' });
    expect(release).toBeDefined();
    await act(async () => { release?.(); });
    await settle();
    const reads = pageReads().filter(one => one.query.includes('s_header'));
    expect(reads).toHaveLength(3);
    expect(reads.at(-1)?.variables['records_after']).toBe('cursor-2');
    expect(page.container.querySelector('[data-testid="wiki-error"]')?.textContent).toContain('fixture pagination failed');
    expect(page.container.querySelector('[data-testid="connection-banner"]')).toBeNull();
  } finally {
    release?.();
    await page.close();
  }
});

test('a refreshed facet keeps focus on the same value when a group is inserted before it', async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  window.history.pushState({}, '', `/e/a.b/${ID}`);
  const fetchPage = globalThis.fetch;
  let groups = [{ key: 'typescript', count: 2 }];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const response = await fetchPage(url, init);
    const query = JSON.parse(typeof init?.body === 'string' ? init.body : '{}').query as string | undefined;
    if (query?.includes('bootstrap')) {
      const answer = await response.json() as { data: { bootstrap: { templates: { name: string; body: string }[] } } };
      const probe = answer.data.bootstrap.templates.find(one => one.name === 'probe')!;
      probe.body = probe.body.replace('      pageSize: 2', `      pageSize: 2
      facets:
        - { field: language, label: { en: Language }, path: facetsLanguage.groupBy }`);
      return Response.json(answer);
    }
    if (query?.includes('s_records') !== true) return response;
    const answer = await response.json() as { data: { s_records: { facetsLanguage: { groupBy: typeof groups } } } };
    answer.data.s_records.facetsLanguage.groupBy = groups;
    return Response.json(answer);
  }) as typeof fetch;
  const page = await render();
  const facet = '[data-testid="table-facet-language-typescript"]';
  try {
    const button = page.container.querySelector<HTMLButtonElement>(facet)!;
    expect(button).not.toBeNull();
    button.focus();
    groups = [{ key: 'javascript', count: 1 }, ...groups];
    await openStream({ revision: '2', fact: 'f2' });
    expect(page.container.querySelector(facet) === button).toBe(true);
    expect(document.activeElement === button).toBe(true);
  } finally {
    await page.close();
  }
});

test('problems SSE notice reloads nav-problems-count', async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  let openCount = 3;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/problems')) {
      return new Response(JSON.stringify({ open: openCount, closed: 0, dismissed: 0, sections: { code: openCount, documents: 0, wiki: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return await (originalFetch as typeof fetch)(input, init);
  }) as typeof fetch;
  window.history.pushState({}, '', '/');
  const page = await render();
  try {
    expect(page.container.querySelector('[data-testid="nav-problems-count"]')?.textContent).toBe('3');
    openCount = 7;
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '1' })); });
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '2', kinds: ['problems'] })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    await settle();
    expect(page.container.querySelector('[data-testid="nav-problems-count"]')?.textContent).toBe('7');
  } finally {
    await page.close();
  }
}, 10_000);

test('sidebar and /p/problems share one /api/problems?view=summary read without ?count=1 races and reload together on SSE', async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  const problemsTemplate = readFileSync(new URL('../../../catalog/templates/pages/problems.yaml', import.meta.url), 'utf8');
  let phase = 1;
  let countRequests = 0;
  let summaryRequests = 0;
  let detailRequests = 0;
  const makeSummary = (open: number, revision: string) => ({
    revision,
    open, closed: 0, dismissed: 0,
    sections: { code: open, documents: 0, wiki: 0 },
    categories: [{ rule: 'large-file', kind: 'warning', sonar: 'code-smell', severity: 'minor', section: 'code', count: open, open, closed: 0, label: { en: 'Large file', ru: 'Большой файл' } }],
    notes: [],
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/graphql') && typeof init?.body === 'string' && init.body.includes('bootstrap')) {
      return Response.json({
        data: {
          bootstrap: { ...bootstrap, templates: [...bootstrap.templates, { name: 'problems', body: problemsTemplate }] },
          navigation,
        },
      });
    }
    if (url.includes('/api/problems?count=1')) {
      countRequests += 1;
      return new Response(JSON.stringify({ revision: `rev-${phase}`, open: 3, closed: 0, dismissed: 0, sections: { code: 3, documents: 0, wiki: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/api/problems') && url.includes('rule=')) {
      detailRequests += 1;
      return new Response(JSON.stringify({ revision: `rev-${phase}`, rule: 'large-file', section: 'code', total: 0, offset: 0, limit: 50, hasMore: false, problems: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('/api/problems')) {
      summaryRequests += 1;
      const open = phase === 1 ? 7 : 9;
      return new Response(JSON.stringify(makeSummary(open, `rev-${phase}`)), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return await (originalFetch as typeof fetch)(input, init);
  }) as typeof fetch;

  window.history.pushState({}, '', '/');
  const page = await render();
  try {
    expect(countRequests).toBe(0);
    expect(summaryRequests).toBe(1);
    expect(page.container.querySelector('[data-testid="nav-problems-count"]')?.textContent).toBe('7');

    await act(async () => {
      const navLink = page.container.querySelector<HTMLAnchorElement>('[data-testid="nav-problems"]');
      expect(navLink).not.toBeNull();
      navLink!.click();
    });
    await settle();
    // Navigating to /p/problems reuses the shared summary without a second request and loads 0 group details while collapsed.
    expect(countRequests).toBe(0);
    expect(summaryRequests).toBe(1);
    expect(detailRequests).toBe(0);
    expect(page.container.querySelector('[data-testid="problems-total"]')?.textContent).toContain('7');
    expect(page.container.querySelector('[data-testid="nav-problems-count"]')?.textContent).toBe('7');

    // An SSE fact update reloads via one summary request and updates both sidebar and page together.
    phase = 2;
    await act(async () => { for (const source of CaseSource.all) source.emit(JSON.stringify({ revision: '3', kinds: ['problems'] })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    await settle();
    expect(countRequests).toBe(0);
    expect(summaryRequests).toBe(2);
    expect(page.container.querySelector('[data-testid="nav-problems-count"]')?.textContent).toBe('9');
    expect(page.container.querySelector('[data-testid="problems-total"]')?.textContent).toContain('9');
  } finally {
    globalThis.fetch = originalFetch;
    await page.close();
  }
}, 10_000);


test('a madarch JSON timeout 504 on the problems summary stays local and never reloads the whole tab', async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  const problemsTemplate = readFileSync(new URL('../../../catalog/templates/pages/problems.yaml', import.meta.url), 'utf8');
  let timedOut = false;
  let productCalls = 0;
  let statusCalls = 0;
  let bootstrapCalls = 0;
  let problemsCalls = 0;
  const makeSummary = (open: number) => ({
    revision: 'rev-1',
    open, closed: 0, dismissed: 0,
    sections: { code: open, documents: 0, wiki: 0 },
    categories: [],
    notes: [],
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/product') && !url.includes('/api/product-')) {
      productCalls += 1;
      return Response.json({ id: 'p1', name: 'Madarch', folder: '/tmp/shop' });
    }
    if (url.includes('/api/status')) {
      statusCalls += 1;
      return Response.json({ publication: 'published', fill: { state: 'idle' } });
    }
    if (url.endsWith('/graphql') && typeof init?.body === 'string' && init.body.includes('bootstrap')) {
      bootstrapCalls += 1;
      return Response.json({
        data: {
          bootstrap: { ...bootstrap, templates: [...bootstrap.templates, { name: 'problems', body: problemsTemplate }] },
          navigation,
        },
      });
    }
    if (url.includes('/api/problems')) {
      problemsCalls += 1;
      if (timedOut) {
        return Response.json({
          message: 'the problems did not finish within 30000 ms; open the page again to read them',
          error: { message: 'the problems did not finish within 30000 ms; open the page again to read them', code: 'TIMEOUT' },
        }, { status: 504 });
      }
      return Response.json(makeSummary(3));
    }
    return await (originalFetch as typeof fetch)(input, init);
  }) as typeof fetch;

  window.history.pushState({}, '', '/p/problems');
  const page = await render();
  try {
    expect(page.container.querySelector('[data-testid="problems-total"]')?.textContent).toContain('3');
    expect(page.container.querySelector('[data-testid="nav-problems-count"]')?.textContent).toBe('3');
    const generation = connectionGeneration();
    const productBefore = productCalls;
    const statusBefore = statusCalls;
    const bootstrapBefore = bootstrapCalls;
    const problemsBefore = problemsCalls;

    timedOut = true;
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: '2', kinds: ['problems'] })); });
    await settle();
    expect(problemsCalls).toBe(problemsBefore + 1);
    expect(connectionState().offline).toBe(false);
    expect(connectionGeneration()).toBe(generation);
    expect(page.container.querySelector('[data-testid="connection-banner"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="problems-total"]')?.textContent).toContain('3');

    // Past the 500 ms probe interval: no probe, no recovery epoch bump, no immediate retry of the timed-out read.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)); });
    await settle();
    expect(productCalls).toBe(productBefore);
    expect(statusCalls).toBe(statusBefore);
    expect(bootstrapCalls).toBe(bootstrapBefore);
    expect(problemsCalls).toBe(problemsBefore + 1);
    expect(connectionState().offline).toBe(false);
    expect(connectionGeneration()).toBe(generation);
  } finally {
    globalThis.fetch = originalFetch;
    reportOnline();
    await page.close();
  }
}, 10_000);

test("catalogue publication pending on an open page waits for Retry-After via status without a 503 storm", async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  const problemsTemplate = readFileSync(new URL("../../../catalog/templates/pages/problems.yaml", import.meta.url), "utf8");
  let pubState: "published" | "pending" = "published";
  let openCount = 3;
  let problems503 = 0;
  let problemsCount200 = 0;
  let problemsListing200 = 0;
  let graphql503 = 0;
  let statusCalls = 0;
  let disposed = false;
  const pendingFetches: { url: string; release: () => void; abort: () => void }[] = [];

  const makeSummary = (open: number) => ({
    revision: "rev-1", open, closed: 0, dismissed: 0,
    sections: { code: open, documents: 0, wiki: 0 },
    categories: [{ rule: "large-file", kind: "warning", sonar: "code-smell", severity: "minor", section: "code", action: "fix", open, closed: 0, label: { en: "Large file", ru: "Большой файл" } }],
    notes: [],
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/product") && !url.includes("/api/product-")) {
      return Response.json({ id: "p1", name: "Madarch", folder: "/tmp/shop" });
    }
    if (url.includes("/api/status")) {
      statusCalls += 1;
      return Response.json({ publication: pubState, fill: { state: "idle" } });
    }
    if (pubState === "pending" && (url.includes("/api/problems") || url.includes("/api/settings") || url.endsWith("/graphql"))) {
      await new Promise<void>((resolve, reject) => {
        if (disposed || init?.signal?.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
        const cleanup = (): void => {
          init?.signal?.removeEventListener("abort", onAbort);
          const at = pendingFetches.findIndex((item) => item.release === release);
          if (at >= 0) pendingFetches.splice(at, 1);
        };
        const onAbort = (): void => { cleanup(); reject(new DOMException("Aborted", "AbortError")); };
        const release = (): void => { cleanup(); resolve(); };
        const abort = (): void => { cleanup(); reject(new DOMException("Aborted", "AbortError")); };
        init?.signal?.addEventListener("abort", onAbort, { once: true });
        pendingFetches.push({ url, release, abort });
      });
      if (url.includes("/api/problems")) problems503 += 1;
      if (url.endsWith("/graphql")) graphql503 += 1;
      return Response.json(
        { publication: "pending", message: "The catalogue is being published. Please wait; no catalogue is available yet." },
        { status: 503, headers: { "retry-after": "1", "cache-control": "no-store" } },
      );
    }
    if (url.endsWith("/graphql") && typeof init?.body === "string" && init.body.includes("bootstrap")) {
      return Response.json({
        data: {
          bootstrap: { ...bootstrap, templates: [...bootstrap.templates, { name: "problems", body: problemsTemplate }] },
          navigation,
        },
      });
    }
    if (url.includes("/api/problems")) {
      if (url.includes("count=1")) problemsCount200 += 1;
      else problemsListing200 += 1;
      return Response.json(makeSummary(openCount));
    }
    return await (originalFetch as typeof fetch)(input, init);
  }) as typeof fetch;

  window.history.pushState({}, "", "/p/problems");
  const page = await render();
  try {
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("3");
    expect(page.container.querySelector("[data-testid=\"nav-problems-count\"]")?.textContent).toBe("3");

    pubState = "pending";
    openCount = 7;
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: "2", kinds: ["problems"] })); });
    await settle();

    // Release the pre-gate in-flight batch once; unpatched code triggers follow-up requests into pendingFetches.
    const firstBatch = pendingFetches.splice(0);
    expect(firstBatch.length).toBeGreaterThan(0);
    await act(async () => { for (const item of firstBatch) item.release(); });
    await settle();

    const statusAtGateClose = statusCalls;
    // Retry-After is 1 s: status scheduler must not poll early before 1 s.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await settle();
    expect(statusCalls).toBe(statusAtGateClose);

    // Wait outside act() past Retry-After (1 s) so timers fire once without spinning act() microtasks.
    await new Promise((resolve) => setTimeout(resolve, 650));
    await settle();
    expect(statusCalls).toBe(statusAtGateClose + 1);

    const stormBatch = pendingFetches.splice(0);
    if (stormBatch.length > 0) {
      await act(async () => { for (const item of stormBatch) item.release(); });
      await settle();
    }

    expect(stormBatch).toHaveLength(0);
    expect(problems503).toBeLessThanOrEqual(1);
    expect(graphql503).toBeLessThanOrEqual(1);
    expect(page.container.querySelector("[data-publication=\"pending\"]")).not.toBeNull();
    expect(page.container.querySelector("[data-testid=\"connection-banner\"]")).toBeNull();
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("3");

    const statusBeforePublish = statusCalls;
    pubState = "published";
    await new Promise((resolve) => setTimeout(resolve, 1150));
    await settle();
    await openStream({ revision: "3", catalogue: "c1", fact: "f2", run: "r1" });

    expect(statusCalls).toBeGreaterThan(statusBeforePublish);
    expect(page.container.querySelector("[data-publication]")).toBeNull();
    expect(page.container.querySelector("[data-testid=\"nav-problems-count\"]")?.textContent).toBe("7");
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("7");
    expect(problemsCount200).toBe(0);
    expect(problemsListing200).toBe(2);
  } finally {
    disposed = true;
    for (const item of pendingFetches.splice(0)) item.abort();
    globalThis.fetch = originalFetch;
    reportOnline();
    await page.close();
  }
}, 15_000);

test("reconnecting after offline while catalogue publication is pending triggers zero 503 reads on /api/problems and /graphql", async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  const problemsTemplate = readFileSync(new URL("../../../catalog/templates/pages/problems.yaml", import.meta.url), "utf8");
  let pubState: "published" | "pending" = "published";
  let openCount = 3;
  let problems503 = 0;
  let graphql503 = 0;
  let disposed = false;
  const pendingFetches: { url: string; release: () => void; abort: () => void }[] = [];

  const makeListing = (open: number) => ({
    open, closed: 0, dismissed: 0,
    sections: { code: open, documents: 0, wiki: 0 },
    categories: [{ rule: "large-file", kind: "warning", sonar: "code-smell", severity: "minor", section: "code", action: "fix", open, closed: 0, label: { en: "Large file", ru: "Большой файл" } }],
    problems: [],
    notes: [],
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/product") && !url.includes("/api/product-")) {
      return Response.json({ id: "p1", name: "Madarch", folder: "/tmp/shop" });
    }
    if (url.includes("/api/status")) {
      return Response.json({ publication: pubState, fill: { state: "idle" } });
    }
    if (pubState === "pending" && (url.includes("/api/problems") || url.includes("/api/settings") || url.endsWith("/graphql"))) {
      await new Promise<void>((resolve, reject) => {
        if (disposed || init?.signal?.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
        const cleanup = (): void => {
          init?.signal?.removeEventListener("abort", onAbort);
          const at = pendingFetches.findIndex((item) => item.release === release);
          if (at >= 0) pendingFetches.splice(at, 1);
        };
        const onAbort = (): void => { cleanup(); reject(new DOMException("Aborted", "AbortError")); };
        const release = (): void => { cleanup(); resolve(); };
        const abort = (): void => { cleanup(); reject(new DOMException("Aborted", "AbortError")); };
        init?.signal?.addEventListener("abort", onAbort, { once: true });
        pendingFetches.push({ url, release, abort });
      });
      if (url.includes("/api/problems")) problems503 += 1;
      if (url.endsWith("/graphql")) graphql503 += 1;
      return Response.json(
        { publication: "pending", message: "The catalogue is being published. Please wait; no catalogue is available yet." },
        { status: 503, headers: { "retry-after": "1", "cache-control": "no-store" } },
      );
    }
    if (url.endsWith("/graphql") && typeof init?.body === "string" && init.body.includes("bootstrap")) {
      return Response.json({
        data: {
          bootstrap: { ...bootstrap, templates: [...bootstrap.templates, { name: "problems", body: problemsTemplate }] },
          navigation,
        },
      });
    }
    if (url.includes("/api/problems")) {
      return Response.json(url.includes("count=1") ? { open: openCount, closed: 0, dismissed: 0, sections: { code: openCount, documents: 0, wiki: 0 } } : makeListing(openCount));
    }
    return await (originalFetch as typeof fetch)(input, init);
  }) as typeof fetch;

  window.history.pushState({}, "", "/p/problems");
  const page = await render();
  try {
    expect(page.container.querySelector("[data-testid=\"nav-problems-count\"]")?.textContent).toBe("3");

    pubState = "pending";
    openCount = 5;
    await act(async () => { reportOffline("offline", { stream: true }); });
    await new Promise((resolve) => setTimeout(resolve, 650));
    await settle();
    const stormBatch = pendingFetches.splice(0);
    if (stormBatch.length > 0) {
      await act(async () => { for (const item of stormBatch) item.release(); });
      await settle();
    }

    expect(stormBatch).toHaveLength(0);
    expect(problems503).toBe(0);
    expect(graphql503).toBe(0);
    expect(page.container.querySelector("[data-publication=\"pending\"]")).not.toBeNull();

    pubState = "published";
    await new Promise((resolve) => setTimeout(resolve, 1150));
    await settle();
    await openStream({ revision: "2", catalogue: "c1", fact: "f2", run: "r1" });

    expect(page.container.querySelector("[data-publication]")).toBeNull();
    expect(page.container.querySelector("[data-testid=\"nav-problems-count\"]")?.textContent).toBe("5");
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("5");
  } finally {
    disposed = true;
    for (const item of pendingFetches.splice(0)) item.abort();
    globalThis.fetch = originalFetch;
    reportOnline();
    await page.close();
  }
}, 15_000);

test("HTTP 504 offline recovery checks /api/status after /api/product before reading problems", async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  const problemsTemplate = readFileSync(new URL("../../../catalog/templates/pages/problems.yaml", import.meta.url), "utf8");
  let pubState: "published" | "pending" = "published";
  let problemsBehavior: "ok" | "504" | "pending" = "ok";
  let openCount = 3;
  let productCalls = 0;
  let statusCalls = 0;
  let problems503 = 0;
  let graphql503 = 0;

  const makeListing = (open: number) => ({
    open, closed: 0, dismissed: 0,
    sections: { code: open, documents: 0, wiki: 0 },
    categories: [{ rule: "large-file", kind: "warning", sonar: "code-smell", severity: "minor", section: "code", action: "fix", open, closed: 0, label: { en: "Large file", ru: "Большой файл" } }],
    problems: Array.from({ length: open }, (_, i) => ({
      id: "large-file\u0000f-" + i, identity: "f-" + i, section: "code", rule: "large-file", kind: "warning", sonar: "code-smell", severity: "minor",
      place: { label: "src/f" + i + ".ts", href: null, key: null }, entity: null,
      sentence: "Issue " + i, message: "Issue " + i, text: { code: "consistencyFinding", args: { cause: "Issue " + i } },
      evidence: [], file: "src/f" + i + ".ts", line: 1, by: null, at: null, closed: false,
    })),
    notes: [],
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/product") && !url.includes("/api/product-")) {
      productCalls += 1;
      return Response.json({ id: "p1", name: "Madarch", folder: "/tmp/shop" });
    }
    if (url.includes("/api/status")) {
      statusCalls += 1;
      return Response.json({ publication: pubState, fill: { state: "idle" } });
    }
    if (problemsBehavior === "504" && url.includes("/api/problems")) {
      return Response.json({ error: { message: "timed out" } }, { status: 504 });
    }
    if (pubState === "pending" && (url.includes("/api/problems") || url.includes("/api/settings") || url.endsWith("/graphql"))) {
      if (url.includes("/api/problems")) problems503 += 1;
      if (url.endsWith("/graphql")) graphql503 += 1;
      return Response.json(
        { publication: "pending", message: "The catalogue is being published." },
        { status: 503, headers: { "retry-after": "1", "cache-control": "no-store" } },
      );
    }
    if (url.endsWith("/graphql") && typeof init?.body === "string" && init.body.includes("bootstrap")) {
      return Response.json({
        data: {
          bootstrap: { ...bootstrap, templates: [...bootstrap.templates, { name: "problems", body: problemsTemplate }] },
          navigation,
        },
      });
    }
    if (url.includes("/api/problems")) {
      return Response.json(url.includes("count=1") ? { open: openCount, closed: 0, dismissed: 0, sections: { code: openCount, documents: 0, wiki: 0 } } : makeListing(openCount));
    }
    return await (originalFetch as typeof fetch)(input, init);
  }) as typeof fetch;

  window.history.pushState({}, "", "/p/problems");
  const page = await render();
  try {
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("3");

    problemsBehavior = "504";
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: "2", catalogue: "c2" })); });
    await settle();
    expect(connectionState().offline).toBe(true);
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("3");

    pubState = "pending";
    problemsBehavior = "pending";
    openCount = 7;
    const productsBefore = productCalls;
    const statusBefore = statusCalls;
    await act(async () => { retryNow(); });
    await settle();
    expect(productCalls).toBeGreaterThan(productsBefore);
    expect(statusCalls).toBeGreaterThan(statusBefore);
    expect(connectionState().offline).toBe(false);
    expect(problems503).toBe(0);
    expect(graphql503).toBe(0);
    expect(page.container.querySelector("[data-publication=\"pending\"]")).not.toBeNull();
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("3");

    pubState = "published";
    problemsBehavior = "ok";
    await new Promise((resolve) => setTimeout(resolve, 1150));
    await settle();
    await openStream({ revision: "3", catalogue: "c3", fact: "f3", run: "r1" });
    expect(page.container.querySelector("[data-publication]")).toBeNull();
    expect(page.container.querySelector("[data-testid=\"nav-problems-count\"]")?.textContent).toBe("7");
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("7");
  } finally {
    globalThis.fetch = originalFetch;
    reportOnline();
    await page.close();
  }
}, 15_000);

test("catalogue publication failed surfaces explicit message without spinning catalogue reads", async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  const problemsTemplate = readFileSync(new URL("../../../catalog/templates/pages/problems.yaml", import.meta.url), "utf8");
  let pubState: "published" | "failed" = "published";
  let problemsCalls = 0;
  let graphqlQueryCalls = 0;

  const makeListing = (open: number) => ({
    open, closed: 0, dismissed: 0,
    sections: { code: open, documents: 0, wiki: 0 },
    categories: [{ rule: "large-file", kind: "warning", sonar: "code-smell", severity: "minor", section: "code", action: "fix", open, closed: 0, label: { en: "Large file", ru: "Большой файл" } }],
    problems: Array.from({ length: open }, (_, i) => ({
      id: "large-file\u0000f-" + i, identity: "f-" + i, section: "code", rule: "large-file", kind: "warning", sonar: "code-smell", severity: "minor",
      place: { label: "src/f" + i + ".ts", href: null, key: null }, entity: null,
      sentence: "Issue " + i, message: "Issue " + i, text: { code: "consistencyFinding", args: { cause: "Issue " + i } },
      evidence: [], file: "src/f" + i + ".ts", line: 1, by: null, at: null, closed: false,
    })),
    notes: [],
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/product") && !url.includes("/api/product-")) {
      return Response.json({ id: "p1", name: "Madarch", folder: "/tmp/shop" });
    }
    if (url.includes("/api/status")) {
      return Response.json({ publication: pubState, fill: { state: "idle" }, ...(pubState === "failed" ? { message: "term.yaml broken" } : {}) });
    }
    if (url.includes("/api/problems")) {
      problemsCalls += 1;
      if (pubState === "failed") {
        return Response.json({ publication: "failed", message: "term.yaml broken" }, { status: 503 });
      }
      return Response.json(url.includes("count=1") ? { open: 3, closed: 0, dismissed: 0, sections: { code: 3, documents: 0, wiki: 0 } } : makeListing(3));
    }
    if (url.endsWith("/graphql")) {
      if (pubState === "failed") {
        graphqlQueryCalls += 1;
        return Response.json({ publication: "failed", message: "term.yaml broken" }, { status: 503 });
      }
      if (typeof init?.body === "string" && init.body.includes("bootstrap")) {
        return Response.json({
          data: {
            bootstrap: { ...bootstrap, templates: [...bootstrap.templates, { name: "problems", body: problemsTemplate }] },
            navigation,
          },
        });
      }
    }
    return await (originalFetch as typeof fetch)(input, init);
  }) as typeof fetch;

  window.history.pushState({}, "", "/p/problems");
  const page = await render();
  try {
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("3");
    pubState = "failed";
    const problemsBefore = problemsCalls;
    await act(async () => { for (const source of [...CaseSource.all]) source.emit(JSON.stringify({ revision: "2", catalogue: "c2" })); });
    await settle();
    const problemsAfterNotice = problemsCalls;
    const graphqlAfterNotice = graphqlQueryCalls;
    expect(problemsAfterNotice - problemsBefore).toBeLessThanOrEqual(1);

    await new Promise((resolve) => setTimeout(resolve, 600));
    await settle();
    expect(problemsCalls).toBe(problemsAfterNotice);
    expect(graphqlQueryCalls).toBe(graphqlAfterNotice);
    expect(connectionState().offline).toBe(false);
    expect(page.container.querySelector("[data-publication=\"failed\"]")).not.toBeNull();
    expect(page.container.querySelector("[data-testid=\"connection-banner\"]")).toBeNull();
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("3");
  } finally {
    globalThis.fetch = originalFetch;
    reportOnline();
    await page.close();
  }
}, 15_000);

test("late pre-gate status and problems responses do not reopen the gate or overwrite newer rows", async () => {
  CaseSource.all.length = 0;
  globalThis.EventSource = CaseSource as unknown as typeof EventSource;
  const problemsTemplate = readFileSync(new URL("../../../catalog/templates/pages/problems.yaml", import.meta.url), "utf8");
  let pubState: "published" | "pending" = "published";
  let openCount = 3;
  let holdStatus = false;
  let holdSlowProblems = false;
  const held = {
    status: undefined as (() => void) | undefined,
    problems: undefined as (() => void) | undefined,
  };

  const makeListing = (open: number) => ({
    open, closed: 0, dismissed: 0,
    sections: { code: open, documents: 0, wiki: 0 },
    categories: [{ rule: "large-file", kind: "warning", sonar: "code-smell", severity: "minor", section: "code", action: "fix", open, closed: 0, label: { en: "Large file", ru: "Большой файл" } }],
    problems: Array.from({ length: open }, (_, i) => ({
      id: "large-file\u0000f-" + i, identity: "f-" + i, section: "code", rule: "large-file", kind: "warning", sonar: "code-smell", severity: "minor",
      place: { label: "src/f" + i + ".ts", href: null, key: null }, entity: null,
      sentence: "Issue " + i, message: "Issue " + i, text: { code: "consistencyFinding", args: { cause: "Issue " + i } },
      evidence: [], file: "src/f" + i + ".ts", line: 1, by: null, at: null, closed: false,
    })),
    notes: [],
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/product") && !url.includes("/api/product-")) {
      return Response.json({ id: "p1", name: "Madarch", folder: "/tmp/shop" });
    }
    if (url.includes("/api/status")) {
      if (holdStatus) {
        holdStatus = false;
        await new Promise<void>((resolve) => { held.status = resolve; });
        return Response.json({ publication: "published", fill: { state: "idle" } });
      }
      return Response.json({ publication: pubState, fill: { state: "idle" } });
    }
    if (url.endsWith("/graphql")) {
      if (pubState === "pending" && typeof init?.body === "string" && init.body.includes("GateCheck")) {
        return Response.json({ publication: "pending", message: "Publishing catalogue." }, { status: 503, headers: { "retry-after": "1" } });
      }
      if (typeof init?.body === "string" && init.body.includes("bootstrap")) {
        return Response.json({
          data: {
            bootstrap: { ...bootstrap, templates: [...bootstrap.templates, { name: "problems", body: problemsTemplate }] },
            navigation,
          },
        });
      }
    }
    if (url.includes("/api/problems")) {
      if (holdSlowProblems && !url.includes("count=1")) {
        holdSlowProblems = false;
        await new Promise<void>((resolve) => { held.problems = resolve; });
        return Response.json(makeListing(1));
      }
      if (pubState === "pending") {
        return Response.json({ publication: "pending", message: "Publishing catalogue." }, { status: 503, headers: { "retry-after": "1" } });
      }
      return Response.json(url.includes("count=1") ? { open: openCount, closed: 0, dismissed: 0, sections: { code: openCount, documents: 0, wiki: 0 } } : makeListing(openCount));
    }
    return await (originalFetch as typeof fetch)(input, init);
  }) as typeof fetch;

  window.history.pushState({}, "", "/p/problems");
  const page = await render();
  try {
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("3");

    holdStatus = true;
    holdSlowProblems = true;
    const staleStatusPromise = refreshFillStatus("").then(
      () => "ok",
      (err: unknown) => err instanceof Error ? err.message : String(err),
    );
    const staleProblemsPromise = readProblems("").then(
      () => "ok",
      (err: unknown) => err instanceof Error ? err.message : String(err),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(held.status).toBeDefined();
    expect(held.problems).toBeDefined();

    // Close gate via GraphQL 503 publication pending while pre-gate status & problems are still in flight.
    pubState = "pending";
    openCount = 7;
    const gqlResult = await postQuery("", "query GateCheck { navigation { product } }", {});
    expect(gqlResult.publication?.status).toBe("pending");
    expect(connectionState().publication?.status).toBe("pending");

    // Pre-gate status resolving "published" later must be rejected as stale and MUST NOT reopen the gate.
    let staleStatusOutcome = "";
    await act(async () => { held.status?.(); staleStatusOutcome = await staleStatusPromise; });
    await settle();
    expect(staleStatusOutcome).toBe("stale status response");
    expect(connectionState().publication?.status).toBe("pending");
    expect(page.container.querySelector("[data-publication=\"pending\"]")).not.toBeNull();

    // Pre-gate problems resolving 200 (open: 1) later must be rejected as stale and never overwrite held rows.
    let staleProblemsOutcome = "";
    await act(async () => { held.problems?.(); staleProblemsOutcome = await staleProblemsPromise; });
    await settle();
    expect(staleProblemsOutcome).toContain("stale response");
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("3");

    // Finally publish cleanly and confirm openCount=7 takes effect without stale pre-gate data overwriting it.
    pubState = "published";
    await act(async () => { await refreshFillStatus(""); });
    await settle();
    await openStream({ revision: "2", catalogue: "c2", fact: "f2", run: "r1" });
    expect(connectionState().publication).toBeNull();
    expect(page.container.querySelector("[data-publication]")).toBeNull();
    expect(page.container.querySelector("[data-testid=\"problems-total\"]")?.textContent).toContain("7");
  } finally {
    held.status?.();
    held.problems?.();
    globalThis.fetch = originalFetch;
    reportOnline();
    await page.close();
  }
}, 15_000);
