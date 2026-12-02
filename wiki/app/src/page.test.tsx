/**
 * The page components (decision 0036, section 7): each draws only the data its section was handed and the parameters the
 * template states. The responses here are mocked; the schema is checked by `compose.test.ts`.
 */
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { PageView } = await import('./page.js');
const { searchWhere } = await import('./components/table.js');
const { linkOfNode } = await import('./components/diagram-links.js');
const { i18n } = await import('./i18n.js');
await i18n.changeLanguage('en');

afterAll(() => { GlobalRegistrator.unregister(); });

type Section = Parameters<typeof PageView>[0]['composition']['sections'][number];

function section(id: string, component: string, params: Record<string, unknown>, extra: Partial<Section> = {}): Section {
  return { id, component, on: 'subject', replace: false, params, line: 1, alias: `s_${id}`, ...extra } as Section;
}

function compositionOf(sections: Section[]): Parameters<typeof PageView>[0]['composition'] {
  return { template: 'probe', operation: '', variables: {}, sections, findings: [] };
}

async function renderPage(sections: Section[], data: Record<string, unknown>, runtime: Partial<Parameters<typeof PageView>[0]['runtime']> = {}): Promise<{ container: HTMLElement; reloads: Record<string, unknown>[]; close: () => Promise<void> }> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const reloads: Record<string, unknown>[] = [];
  await act(async () => {
    root.render(createElement(PageView, {
      composition: compositionOf(sections),
      data,
      runtime: { base: '', language: 'en', busy: false, variables: {}, product: 'Madarch', navigation: null, pageName: null, role: 'everything', open: () => undefined, reload: (variables: Record<string, unknown>) => { reloads.push(variables); }, ...runtime },
    }));
  });
  return { container, reloads, close: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
}

const entity = (id: string, label: string): Record<string, unknown> => ({ id, kind: 'a.b', label, template: 'entity' });

test('the header shows the title the section read and the kind as a badge', async () => {
  const page = await renderPage([section('header', 'header', { titlePath: 'label', kindPath: 'kind' })], { header: { label: 'Write', kind: 'a.b' } });
  try {
    expect(page.container.querySelector('h1')?.textContent).toBe('Write');
    expect(page.container.textContent).toContain('a.b');
  } finally {
    await page.close();
  }
});

const ID = '00000000-0000-0000-0000-00000000dead';
const navigation = {
  product: 'Madarch',
  groups: [],
  kinds: [{ kind: 'a.b', one: 'A', many: 'As', definition: null, taken: true, authored: false, group: null, nav: null, count: 2, entryId: ID, purpose: null, audience: null }],
  purposes: [],
};

test('the header trails the kind, linked to its page, then the path and the title', async () => {
  const page = await renderPage(
    [section('header', 'header', { titlePath: 'label', kindPath: 'kind', trail: { repository: 'repository', path: 'path' } })],
    { header: { label: 'src/x.ts', kind: 'a.b', repository: 'madarch', path: 'src/x.ts' } },
    { navigation },
  );
  try {
    const kind = page.container.querySelector('[data-testid="trail"] a');
    expect(kind?.textContent).toBe('As');
    expect(kind?.getAttribute('href')).toBe(`/e/catalogue/${ID}?view=records`);
    const trail = page.container.querySelector('[data-testid="trail"]')?.textContent ?? '';
    expect(trail).toContain('madarch');
    expect(trail.endsWith('src')).toBe(true);
    expect(page.container.querySelector('h1')?.textContent).toBe('x.ts');
  } finally {
    await page.close();
  }
});

test('a code page titles the file and trails the folders that hold it', async () => {
  const page = await renderPage(
    [section('header', 'header', { titlePath: 'label', kindPath: 'kind', trail: { repository: 'repository', path: 'path' } })],
    { header: { label: 'src/graph/write.ts', kind: 'a.b', repository: 'madarch', path: 'src/graph/write.ts' } },
    { navigation },
  );
  try {
    expect(page.container.querySelector('h1')?.textContent).toBe('write.ts');
    // The path is not printed twice: the trail names the folders, the title the file (madarch-64o5.83).
    expect(page.container.querySelector('[data-testid="page-path"]')).toBeNull();
    const trail = page.container.querySelector('[data-testid="trail"]')?.textContent ?? '';
    expect(trail.startsWith('As')).toBe(true);
    expect(trail).toContain('madarch / src');
    expect(trail.endsWith('graph')).toBe(true);
    expect(trail).not.toContain('write.ts');
  } finally {
    await page.close();
  }
});

test('a catalogue kind page trails the catalogue and the kind', async () => {
  const page = await renderPage(
    [section('header', 'header', { titlePath: 'label', kindPath: 'kind' })],
    { header: { label: 'Files', kind: 'catalogue' } },
  );
  try {
    const trail = page.container.querySelector('[data-testid="trail"]');
    expect(trail?.querySelector('a')?.getAttribute('href')).toBe('/p/catalogue');
    expect(trail?.textContent).toBe('Entity catalogue/Files');
  } finally {
    await page.close();
  }
});

test('a header the graph answered nothing for falls back to the section title', async () => {
  const page = await renderPage([section('header', 'header', { titlePath: 'label' }, { title: { en: 'Product' } })], { header: null });
  try {
    expect(page.container.querySelector('h1')?.textContent).toBe('Product');
  } finally {
    await page.close();
  }
});

test('facts show each row at its path, and a number is written for the reader', async () => {
  const page = await renderPage(
    [section('facts', 'facts', { rows: [
      { label: { en: 'Files' }, path: 'count', format: 'number' },
      { label: { en: 'Size' }, path: 'bytes', format: 'bytes' },
      { label: { en: 'Contested' }, path: 'contested' },
    ] })],
    { facts: { count: 3723, bytes: 2048, contested: ['url'] } },
  );
  try {
    const text = page.container.textContent ?? '';
    expect(text).toContain('Files');
    expect(text).toContain('3,723');
    expect(text).toContain('2.0 kB');
    expect(text).toContain('url');
  } finally {
    await page.close();
  }
});

test('a relation row names the relation and links to the entity at its other end', async () => {
  const page = await renderPage(
    [section('backlinks', 'relations', { path: 'backlinks', labelPath: 'relation', emptyText: { en: 'Nothing links to it yet.' } })],
    { backlinks: { backlinks: { totalCount: 1, edges: [{ node: { relation: 'sample.belongs', label: 'belongs to the sample', from: entity('1', 'src') } }] } } },
  );
  try {
    // The graph supplies product vocabulary; the client does not translate relation identifiers.
    expect(page.container.textContent).toContain('belongs to the sample');
    expect(page.container.querySelector('a')?.getAttribute('href')).toBe('/e/a.b/1');
  } finally {
    await page.close();
  }
});

test('an empty relation section is not drawn at all, and its empty sentence is gone (madarch-64o5.83)', async () => {
  // A relation with no rows is no relation: the page shows no box and no heading over nothing (the owner's fix (a) 5).
  const page = await renderPage([section('backlinks', 'relations', { path: 'backlinks', emptyText: { en: 'Nothing links to it yet.' } })], { backlinks: null });
  try {
    expect(page.container.textContent).not.toContain('Nothing links to it yet.');
    expect(page.container.querySelector('[data-section="backlinks"]')).toBeNull();
  } finally {
    await page.close();
  }
});

test('a table draws its columns, links a row that is an entity, and asks for the next page', async () => {
  const page = await renderPage(
    [section('records', 'table', { path: 'instances', pageSize: 2, columns: [{ label: { en: 'Label' }, path: 'node.label' }, { label: { en: 'Kind' }, path: 'node.kind' }] }, { query: 'instances(first: $records_first, after: $records_after)' })],
    { records: { instances: { totalCount: 3, pageInfo: { hasNextPage: true, endCursor: 'c2' }, edges: [{ node: entity('1', 'a') }, { node: entity('2', 'b') }] } } },
  );
  try {
    expect(page.container.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(page.container.querySelector('tbody a')?.getAttribute('href')).toBe('/e/a.b/1');
    const next = [...page.container.querySelectorAll('button')].find((one) => one.textContent === '→');
    await act(async () => { next?.click(); });
    expect(page.reloads).toEqual([{ records_after: 'c2' }]);
  } finally {
    await page.close();
  }
});

test('an empty table says so in one line and offers no pager', async () => {
  const page = await renderPage(
    [section('records', 'table', { path: 'instances', columns: [{ label: { en: 'Label' }, path: 'node.label' }] }, { query: 'instances(first: $records_first, after: $records_after)' })],
    { records: { instances: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, edges: [] } } },
  );
  try {
    expect(page.container.querySelector('[data-testid="table-empty"]')?.textContent).toBe('No records yet');
    expect(page.container.textContent).not.toContain('0–0');
    expect([...page.container.querySelectorAll('button')]).toHaveLength(0);
  } finally {
    await page.close();
  }
});

test('a table whose records fit one page offers no pager line', async () => {
  const page = await renderPage(
    [section('records', 'table', { path: 'instances', pageSize: 50, columns: [{ label: { en: 'Label' }, path: 'node.label' }] }, { query: 'instances(first: $records_first, after: $records_after)' })],
    { records: { instances: { totalCount: 2, pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: entity('1', 'a') }, { node: entity('2', 'b') }] } } },
  );
  try {
    expect(page.container.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(page.container.textContent).not.toContain('1–2 / 2');
    expect([...page.container.querySelectorAll('button')].some((one) => one.textContent === '→')).toBe(false);
  } finally {
    await page.close();
  }
});

test('a table with a next page draws its pager even when the page holds fewer rows than the default size', async () => {
  const rows = Array.from({ length: 20 }, (_, at) => ({ node: entity(String(at), `row ${String(at)}`) }));
  const page = await renderPage(
    [section('records', 'table', { path: 'instances', columns: [{ label: { en: 'Label' }, path: 'node.label' }] }, { query: 'instances(first: 20, after: $records_after)' })],
    { records: { instances: { totalCount: 30, pageInfo: { hasNextPage: true, endCursor: 'c20' }, edges: rows } } },
  );
  try {
    expect(page.container.textContent).toContain('1–20 / 30');
    const next = [...page.container.querySelectorAll('button')].find((one) => one.textContent === '→');
    expect(next).not.toBeUndefined();
    expect(next?.disabled).toBe(false);
  } finally {
    await page.close();
  }
});

test('a table offers a sort only when its query declares the order variable, and a header press orders both ways', async () => {
  const without = await renderPage([section('rows', 'table', { path: 'rows', columns: [{ label: { en: 'A' }, path: 'node.label', sortField: 'label' }] })], { rows: { totalCount: 0, edges: [] } });
  try {
    expect(without.container.querySelector('[data-testid="table-sort-label"]')).toBeNull();

  } finally {
    await without.close();
  }
  const withOrder = await renderPage([section('rows', 'table', { path: 'rows', columns: [{ label: { en: 'A' }, path: 'node.label', sortField: 'label' }] }, { query: 'allX(orderBy: $rows_orderBy, after: $rows_after)' })], { rows: { rows: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: entity('1', 'one') }] } } });
  try {
    const sort = withOrder.container.querySelector('[data-testid="table-sort-label"]') as HTMLButtonElement;
    expect(sort).not.toBeNull();
    await act(async () => { sort.click(); });

    expect(withOrder.reloads).toEqual([{ rows_orderBy: [{ field: 'label', direction: 'ASC' }] }]);
    await act(async () => { sort.click(); });
    expect(withOrder.reloads).toEqual([{ rows_orderBy: [{ field: 'label', direction: 'ASC' }] }, { rows_orderBy: [{ field: 'label', direction: 'DESC' }] }]);
  } finally {
    await withOrder.close();
  }
});

test('a table offers a search that merges into the where, and clears it again', () => {
  // The control is the kit's input and a Find button; the where it asks is the server's, merged with the facet filters
  // the reader already chose (madarch-64o5.128). The text a browser types is exercised by the walk.
  expect(searchWhere({ language: { _eq: 'typescript' } }, 'label', 'cloud')).toEqual({ language: { _eq: 'typescript' }, label: { _contains: 'cloud' } });
  expect(searchWhere({ language: { _eq: 'typescript' }, label: { _contains: 'cloud' } }, 'label', '')).toEqual({ language: { _eq: 'typescript' } });
});

test('a table draws the search field and its Find button when the query takes a where', async () => {
  const page = await renderPage(
    [section('records', 'table', { path: 'instances', searchField: 'label', filterFields: [{ field: 'label', label: { en: 'Label' } }], columns: [{ label: { en: 'Label' }, path: 'node.label' }] }, { query: 'instances(where: $records_where, first: $records_first, after: $records_after)' })],
    { records: { instances: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, edges: [] } } },
  );
  try {
    expect(page.container.querySelector('[data-testid="table-search"]')).not.toBeNull();
    expect(page.container.querySelector('[data-testid="table-find"]')?.textContent).toBe('Find');
  } finally {
    await page.close();
  }
});

test('a facet carries each value\'s count and narrows the server\'s where', async () => {
  const page = await renderPage(
    [section('records', 'table', { path: 'instances', facets: [{ field: 'language', label: { en: 'Language' }, path: 'facets.groupBy' }], columns: [{ label: { en: 'Path' }, path: 'node.label' }] }, { query: 'instances(where: $records_where, first: $records_first, after: $records_after)' })],
    { records: { instances: { totalCount: 4, pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: entity('1', 'a.ts') }] }, facets: { groupBy: [{ key: 'typescript', count: 3 }, { key: 'yaml', count: 1 }] } } },
  );
  try {
    const typescript = page.container.querySelector('[data-testid="table-facet-language-typescript"]') as HTMLButtonElement;
    expect(typescript.textContent).toContain('3');
    await act(async () => { typescript.click(); });
    expect(page.reloads).toEqual([{ records_where: { language: { _eq: 'typescript' } } }]);
    expect((page.container.querySelector('[data-testid="table-facet-language-typescript"]') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true');
  } finally {
    await page.close();
  }
});

test('an empty text section says the description is not written yet', async () => {
  const page = await renderPage([section('body', 'text', { path: 'body' })], { body: { body: '' } });
  try {
    expect(page.container.querySelector('[data-testid="text-empty"]')?.textContent).toBe('The description is not written yet.');
  } finally {
    await page.close();
  }
});

test('the text section draws the graph\'s Markdown and drops raw HTML', async () => {
  const page = await renderPage([section('body', 'text', { path: 'body' })], { body: { body: '# Title\n\nA *word*.\n\n<script>alert(1)</script>\n' } });
  try {
    expect(page.container.querySelector('h1')?.textContent).toBe('Title');
    expect(page.container.querySelector('em')?.textContent).toBe('word');
    expect(page.container.querySelector('script')).toBeNull();
  } finally {
    await page.close();
  }
});

test('a tabs section draws the chosen section and hides the rest', async () => {
  const page = await renderPage([
    section('around', 'tabs', { sections: ['one', 'two'] }, { title: { en: 'Around' } }),
    section('one', 'facts', { rows: [{ label: { en: 'One' }, path: 'a' }] }, { title: { en: 'First' } }),
    section('two', 'facts', { rows: [{ label: { en: 'Two' }, path: 'b' }] }, { title: { en: 'Second' } }),
  ], { around: null, one: { a: 1 }, two: { b: 2 } });
  try {
    expect(page.container.querySelector('[role="tabpanel"]')?.textContent).toContain('One');
    expect(page.container.querySelector('[role="tabpanel"]')?.textContent).not.toContain('Two');
    const second = [...page.container.querySelectorAll('[role="tab"]')].find((one) => one.textContent === 'Second');
    await act(async () => { second?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
    expect(page.container.querySelector('[role="tabpanel"]')?.textContent).toContain('Two');
  } finally {
    await page.close();
  }
});

test('the diagram shows the server\'s three pictures as tabs, and asks for one format at a time', async () => {
  const requested: string[] = [];
  const real = globalThis.fetch;
  (globalThis as { fetch: typeof fetch }).fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    requested.push(url);
    const body = url.includes('format=likec4')
      ? { format: 'likec4', entity: { id: 'uid', kind: 'a.b', label: 'Write' }, depth: 1, folded: 0, truncated: false, workspace: 'specification {}\n', view: {}, links: { n0: '/e/a.b/uid' } }
      : { format: 'mermaid', entity: { id: 'uid', kind: 'a.b', label: 'Write' }, depth: 1, folded: 0, truncated: false, source: 'flowchart LR\n  n0["Write"]\n' };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  try { window.localStorage.removeItem('madarch-wiki-diagram'); } catch { /* no storage */ }
  const page = await renderPage([section('diagram', 'diagram', { depth: 1, aggregateAbove: 12 })], { diagram: { id: 'uid' } });
  try {
    // One picture with a renderer choice, not three tabs beside each other (madarch-64o5.83).
    const renderers = [...page.container.querySelectorAll('[data-testid^="diagram-renderer-"]')].map((one) => one.textContent);
    expect(renderers).toEqual(['LikeC4', 'Mermaid', 'archify']);
    // The first renderer is the picture drawn by itself: LikeC4's view is asked for at once.
    expect(requested).toHaveLength(1);
    expect(requested[0]).toContain('/render/diagram?entity=uid');
    expect(requested[0]).toContain('format=likec4');
    const mermaid = page.container.querySelector('[data-testid="diagram-renderer-mermaid"]');
    await act(async () => { mermaid?.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })); await Promise.resolve(); });
    expect(requested.some((one) => one.includes('format=mermaid'))).toBe(true);
    const archify = page.container.querySelector('[data-testid="diagram-renderer-archify"]');
    await act(async () => { archify?.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 })); await Promise.resolve(); });
    const frame = page.container.querySelector('iframe');
    expect(frame?.getAttribute('src')).toContain('format=archify');
  } finally {
    (globalThis as { fetch: typeof fetch }).fetch = real;
    await page.close();
  }
});


test('a failed picture says what happened in the reader\'s language and names the place the server reported', async () => {
  const real = globalThis.fetch;
  (globalThis as { fetch: typeof fetch }).fetch = (async () => new Response(JSON.stringify({ code: 'FAILED', message: 'the picture did not draw within 2 s' }), { status: 500 })) as unknown as typeof fetch;
  try { window.localStorage.removeItem('madarch-wiki-diagram'); } catch { /* no storage */ }
  const page = await renderPage([section('diagram', 'diagram', { depth: 1 })], { diagram: { id: 'uid' } });
  try {
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const words = page.container.textContent ?? '';
    expect(words).toContain('The diagram could not be built.');
    expect(page.container.querySelector('[data-testid="diagram-failure-place"]')?.textContent).toBe('the picture did not draw within 2 s');
  } finally {
    (globalThis as { fetch: typeof fetch }).fetch = real;
    await page.close();
  }
});

test('a pressed node opens the page the server named for it', () => {
  expect(linkOfNode({ n1: '/e/a.b/1' }, { id: 'n1' })).toBe('/e/a.b/1');
  expect(linkOfNode({ n1: '/e/a.b/1' }, { id: 'other', modelRef: 'n1' })).toBe('/e/a.b/1');
  expect(linkOfNode({}, { id: 'n9' })).toBeUndefined();
});

test('a section the template does not open for the reader\'s role stands on the page under its title', async () => {
  const held = section('facts', 'facts', { rows: [{ label: { en: 'Name' }, path: 'label' }] }, { title: { en: 'Facts', ru: 'Факты' }, roles: { open: ['engineer'] } });
  const data = { facts: { label: 'The shop' } };
  const analyst = await renderPage([held], data, { role: 'analyst' });
  try {
    const collapsed = analyst.container.querySelector('[data-testid="collapsed-section"]');
    expect(collapsed?.getAttribute('data-section-id')).toBe('facts');
    expect(collapsed?.querySelector('summary')?.textContent).toBe('Facts');
    expect(collapsed?.hasAttribute('open')).toBe(false);
    expect(collapsed?.textContent).toContain('The shop');
  } finally {
    await analyst.close();
  }
  const engineer = await renderPage([held], data, { role: 'engineer' });
  try {
    expect(engineer.container.querySelector('[data-testid="collapsed-section"]')).toBeNull();
    expect(engineer.container.querySelector('h2')?.textContent).toBe('Facts');
    expect(engineer.container.textContent).toContain('The shop');
  } finally {
    await engineer.close();
  }
  // The reader of every role opens every section, as the product's own default role does.
  const everything = await renderPage([held], data, { role: 'everything' });
  try {
    expect(everything.container.querySelector('[data-testid="collapsed-section"]')).toBeNull();
  } finally {
    await everything.close();
  }
});

test('the details block states every field, marks a disputed one and names the place its value rests on', async () => {
  const page = await renderPage([section('details', 'details', { path: 'details' })], {
    details: { details: [
      { name: 'lines', type: 'integer', key: false, value: 12, contested: false, assertions: [{ source: { label: 'code-index' }, selected: true, recordedAt: '2026-01-01T00:00:00Z', evidence: [{ target: { label: 'r1/src/a.ts' }, locator: { lineStart: 4 } }] }] },
      { name: 'url', type: 'text', key: false, value: null, contested: true, assertions: [{ source: { label: 'one' }, selected: true, recordedAt: '2026-01-01T00:00:00Z', evidence: [] }] },
      { name: 'path', type: 'text', key: true, value: 'src/a.ts', contested: false, assertions: [] },
    ] },
  });
  try {
    expect(page.container.querySelectorAll('[data-testid="detail-value"]')).toHaveLength(3);
    expect(page.container.textContent).toContain('12');
    expect(page.container.querySelector('[data-testid="detail-key"]')).not.toBeNull();
    expect(page.container.querySelector('[data-testid="contested"]')).not.toBeNull();
    const source = page.container.querySelector('[data-testid="detail-source"]')?.textContent ?? '';
    expect(source).toContain('code-index');
    expect(source).toContain('r1/src/a.ts:4');
  } finally { await page.close(); }
});

test('the breadcrumb walks the containers the graph answered, each one a link into its page', async () => {
  const page = await renderPage([section('header', 'header', { titlePath: 'label', chainPath: 'trail' })], {
    header: { id: '9', kind: 'a.file', label: 'a.ts', trail: [{ id: '1', kind: 'a.repository', label: 'r1' }, { id: '2', kind: 'a.directory', label: 'src' }] },
  });
  try {
    const links = [...page.container.querySelectorAll('nav a, [data-testid="page-header"] a')].map((one) => one.getAttribute('href'));
    expect(links).toContain('/e/a.repository/1');
    expect(links).toContain('/e/a.directory/2');
  } finally { await page.close(); }
});

test('a template finding is listed above the page, which still stands', async () => {
  const page = await renderPage([section('header', 'header', { titlePath: 'label' })], { header: { label: 'Write' } }, {
    findings: [{ file: 'templates/entity.yaml', line: 12, path: 'sections.diagram.params.depth', message: 'depth is 3; the schema takes one of 1, 2' }],
  });
  try {
    expect(page.container.querySelector('[data-testid="page-title"]')?.textContent).toBe('Write');
    const findings = page.container.querySelector('[data-testid="template-findings"]')?.textContent ?? '';
    expect(findings).toContain('templates/entity.yaml:12');
    expect(findings).toContain('depth is 3');
  } finally { await page.close(); }
});
