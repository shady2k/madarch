/**
 * The page components (decision 0036, section 7): each draws only the data its section was handed and the parameters the
 * template states. The responses here are mocked; the schema is checked by `compose.test.ts`.
 */
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({
  url: 'http://localhost/',
  settings: { fetch: { interceptor: { async beforeAsyncRequest({ request, window }) {
    if (new URL(request.url).pathname !== '/render/diagram') return;
    return new window.Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
  } } } },
});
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

function compositionOf(sections: Section[], extra: Partial<Parameters<typeof PageView>[0]['composition']> = {}): Parameters<typeof PageView>[0]['composition'] {
  return { template: 'probe', operation: '', variables: {}, sections, findings: [], ...extra };
}

async function renderPage(sections: Section[], data: Record<string, unknown>, runtime: Partial<Parameters<typeof PageView>[0]['runtime']> = {}, composition: Partial<Parameters<typeof PageView>[0]['composition']> = {}): Promise<{ container: HTMLElement; reloads: Record<string, unknown>[]; close: () => Promise<void> }> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const reloads: Record<string, unknown>[] = [];
  await act(async () => {
    root.render(createElement(PageView, {
      composition: compositionOf(sections, composition),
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

test('tabs omit sections excluded from the composed page and open the first surviving group', async () => {
  const page = await renderPage([
    section('tabs', 'tabs', { groups: [{ sections: ['diagram'] }, { sections: ['otherExcluded', 'details'] }] }),
    section('details', 'header', { titlePath: 'label' }, { title: { en: 'Details' } }),
  ], { details: { label: 'Visible information' } });
  try {
    expect([...page.container.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(['Details']);
    expect(page.container.querySelector('[role="tabpanel"]')?.textContent).toContain('Visible information');
  } finally {
    await page.close();
  }
});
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

test('legacy provenance shows useful text and a shortened commit without a content digest', async () => {
  const revision = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0';
  const digest = 'a'.repeat(64);
  const page = await renderPage(
    [section('header', 'header', { titlePath: 'label', provenancePath: 'origin' })],
    { header: { label: 'orders', origin: `file-index · src/model.ts · ${revision} · ${digest}` } },
  );
  try {
    const proof = page.container.querySelector('[data-testid="provenance-chip"]');
    expect(proof?.textContent).toContain('src/model.ts');
    expect(proof?.textContent).toContain('a1b2c3d');
    expect(proof?.textContent).not.toContain(revision);
    expect(proof?.textContent).not.toContain(digest);
  } finally { await page.close(); }
});

test('an origin that names only the place a value was read shows that place, never a digest', async () => {
  // A database's origin is the file and the line db-schema read its statement at since `madarch-47vw.38`, and the reader
  // reads that place on the header: a content digest names no place (madarch-47vw.39).
  const page = await renderPage(
    [section('header', 'header', { titlePath: 'label', provenancePath: 'origin' })],
    { header: { label: 'madarch', origin: 'db/schema.sql:1' } },
  );
  try {
    expect(page.container.querySelector('[data-testid="provenance-chip"]')?.textContent).toBe('db/schema.sql:1');
  } finally { await page.close(); }
  const digest = 'a'.repeat(64);
  const stored = await renderPage(
    [section('header', 'header', { titlePath: 'label', provenancePath: 'origin' })],
    { header: { label: 'madarch', origin: digest } },
  );
  try {
    expect(stored.container.querySelector('[data-testid="provenance-chip"]')).toBeNull();
  } finally { await stored.close(); }
});

test('an origin object shows the place and the commit its locator carries, never the whole revision', async () => {
  // An entity's origin is an assertion: its evidence locator holds the file, the line and the commit the value was
  // read at, and the assertion itself states no commit of its own (ALX-3034).
  const revision = 'b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1';
  const page = await renderPage(
    [section('header', 'header', { titlePath: 'label', provenancePath: 'origin' })],
    {
      header: {
        label: 'schema',
        origin: {
          evidence: [{
            targetUid: ID,
            target: { id: ID, kind: 'a.blob', label: 'schema.sql' },
            locator: { repository: 'app', path: 'db/schema.sql', lineStart: 12, lineEnd: 12, commit: revision },
          }],
          source: { id: 'src', kind: 'a.source', label: 'db-schema' },
        },
      },
    },
  );
  try {
    const proof = page.container.querySelector('[data-testid="provenance-chip"]');
    expect(proof?.textContent).toContain('db/schema.sql:12');
    expect(proof?.textContent).toContain('b2c3d4e');
    expect(proof?.textContent).not.toContain(revision);
  } finally {
    await page.close();
  }
});

test('a trail whose folder repeats the repository\'s name says it once (ALX-2610)', async () => {
  const page = await renderPage(
    [section('header', 'header', { titlePath: 'label', kindPath: 'kind', trail: { repository: 'repository', path: 'path' } })],
    { header: { label: 'src/x.ts', kind: 'a.b', repository: 'madarch-checkout', path: 'madarch-checkout/src/x.ts' } },
    { navigation },
  );
  try {
    const trail = page.container.querySelector('[data-testid="trail"]')?.textContent ?? '';
    expect(trail).not.toContain('madarch-checkout / madarch-checkout');
    expect(trail).toContain('madarch-checkout');
    // The trail ends where the file stands: its title is the heading below the trail, not another stop.
    expect(trail.endsWith('src')).toBe(true);
    expect(page.container.querySelector('h1')?.textContent).toBe('x.ts');
  } finally {
    await page.close();
  }
});

test('the database route\'s trail names the place once: a database named after its repository (ALX-2621)', async () => {
  // The database is named after the repository it is read from, and its chain is that repository: the trail reads the
  // word once, and the repository's own link stays in the page's summary (the facts row) rather than beside the title.
  const page = await renderPage(
    [section('header', 'header', { titlePath: 'label', kindPath: 'kind', chainPath: 'trail' })],
    {
      header: {
        id: '9',
        kind: 'a.database',
        label: 'madarch-checkout',
        trail: [{ id: '1', kind: 'a.repository', label: 'madarch-checkout' }],
      },
    },
    { navigation },
  );
  try {
    const links = [...page.container.querySelectorAll('[data-testid="trail"] a')].map((one) => one.getAttribute('href'));
    const trail = page.container.querySelector('[data-testid="trail"]')?.textContent ?? '';
    expect(links).not.toContain('/e/a.repository/1');
    expect(trail.split('madarch-checkout')).toHaveLength(2);
    expect(page.container.querySelector('h1')?.textContent).toBe('madarch-checkout');
  } finally {
    await page.close();
  }
});

test('a table\'s trail states a word its two ancestors share once, and keeps the nearest (ALX-2621)', async () => {
  // The table's chain is repository then database, and the database carries the repository's own name: the reader cannot
  // tell the two stops apart, so the nearer one states the place and the walk up still reaches it.
  const page = await renderPage(
    [section('header', 'header', { titlePath: 'label', kindPath: 'kind', chainPath: 'trail' })],
    {
      header: {
        id: '9',
        kind: 'a.table',
        label: 'orders',
        trail: [
          { id: '1', kind: 'a.repository', label: 'madarch-checkout' },
          { id: '2', kind: 'a.database', label: 'madarch-checkout' },
        ],
      },
    },
    { navigation },
  );
  try {
    const links = [...page.container.querySelectorAll('[data-testid="trail"] a')].map((one) => one.getAttribute('href'));
    // The kind's own page leads the trail, then the one place the two ancestors name.
    expect(links).toEqual(['/p/catalogue', '/e/a.database/2']);
    expect(page.container.querySelector('h1')?.textContent).toBe('orders');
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

test('a relation group draws no empty header row and no pager for a lone page (ALX-2610)', async () => {
  const page = await renderPage(
    [section('backlinks', 'relations', { path: 'backlinks', labelPath: 'relation' }, { query: 'backlinks(first: $backlinks_first, after: $backlinks_after)' })],
    { backlinks: { backlinks: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: { relation: 'sample.belongs', label: 'belongs to the sample', from: entity('1', 'src') } }] } } },
  );
  try {
    // A one-column list needs no header at all: the empty cell said nothing (ALX-2610, flow C).
    expect(page.container.querySelector('[data-testid="relation-group"] thead')).toBeNull();
    expect(page.container.querySelectorAll('[data-testid="relation-group"] th')).toHaveLength(0);
    // Nothing stands before or after this page, so no bar is drawn.
    expect([...page.container.querySelectorAll('button')]).toHaveLength(0);
  } finally {
    await page.close();
  }
});

test('two edges the catalogue words alike in one direction are one group, and each entity is linked once (ALX-2610)', async () => {
  const page = await renderPage(
    [section('backlinks', 'relations', { path: 'backlinks', labelPath: 'relation' })],
    {
      backlinks: { backlinks: { totalCount: 3, pageInfo: { hasNextPage: false, endCursor: null }, edges: [
        { node: { relation: 'code.contains', edge: 'code.contains', inverse: false, label: 'contains', from: entity('1', 'src') } },
        { node: { relation: 'code.holds', edge: 'code.holds', inverse: false, label: 'contains', from: entity('1', 'src') } },
        { node: { relation: 'code.contains', edge: 'code.contains', inverse: false, label: 'contains', from: entity('2', 'docs') } },
      ] } },
    },
  );
  try {
    expect(page.container.querySelectorAll('[data-testid="relation-group"]')).toHaveLength(1);
    const links = [...page.container.querySelectorAll('[data-testid="relation-group"] a')].map((one) => one.getAttribute('href'));
    expect(links).toEqual(['/e/a.b/1', '/e/a.b/2']);
  } finally {
    await page.close();
  }
});

test('a paged relation list pages through the edges it draws, and its pager counts them (ALX-2621)', async () => {
  // Eleven edges reach one file and the section's page holds ten: collapsing by entity would draw two pages with the same
  // link while the pager counted edges (ALX-2621, finding 4). A paged list keeps one row per edge — its unit is the row a
  // reader sees — and a list the whole answer holds still says one entity once.
  const edges = Array.from({ length: 10 }, (_, at) => ({
    node: { relation: `code.imports.${String(at)}`, label: 'imports', inverse: false, from: entity('1', 'the same file') },
  }));
  const paged = await renderPage(
    [section('backlinks', 'relations', { path: 'backlinks', labelPath: 'relation' }, { query: 'backlinks(first: $backlinks_first, after: $backlinks_after)' })],
    { backlinks: { backlinks: { totalCount: 11, pageInfo: { hasNextPage: true, endCursor: 'c10' }, edges } } },
  );
  try {
    expect(paged.container.querySelectorAll('[data-testid="relation-group"] tbody tr')).toHaveLength(10);
    expect(paged.container.querySelector('[data-testid="relation-group"]')?.textContent).toContain('imports · 10');
    // The pager counts the edges the connection holds, which is what its pages walk.
    expect(paged.container.textContent).toContain('1 · 11');
    expect([...paged.container.querySelectorAll('button')].some((one) => one.textContent === '→')).toBe(true);
  } finally {
    await paged.close();
  }
  const whole = await renderPage(
    [section('backlinks', 'relations', { path: 'backlinks', labelPath: 'relation' })],
    { backlinks: { backlinks: { totalCount: 10, pageInfo: { hasNextPage: false, endCursor: null }, edges } } },
  );
  try {
    // The same ten edges, read whole: one entity, one row and one link.
    expect(whole.container.querySelectorAll('[data-testid="relation-group"] tbody tr')).toHaveLength(1);
  } finally {
    await whole.close();
  }
});

test('two relations the catalogue gave no words are two headings, never one (ALX-2621)', async () => {
  // An empty localized label used to be the group's whole key, so every wordless relation of one direction fell into one
  // heading: the answer's own relation keeps them apart.
  const page = await renderPage(
    [section('backlinks', 'relations', { path: 'backlinks', labelPath: 'relation' })],
    { backlinks: { backlinks: { totalCount: 2, pageInfo: { hasNextPage: false, endCursor: null }, edges: [
      { node: { relation: 'code.contains', edge: 'code.contains', inverse: false, from: entity('1', 'src') } },
      { node: { relation: 'code.holds', edge: 'code.holds', inverse: false, from: entity('2', 'docs') } },
    ] } } },
  );
  try {
    expect(page.container.querySelectorAll('[data-testid="relation-group"]')).toHaveLength(2);
  } finally {
    await page.close();
  }
});

test('a section with no answer of its own says the sentence its template gave it (ALX-2621)', async () => {
  // The query-free form is honest only where the component draws the sentence: a file's text with no address names its
  // template's words instead of asking the reader for an address it never had (ALX-2621, finding 6).
  const page = await renderPage(
    [section('source', 'file-text', { repositoryPath: 'repository', pathPath: 'path', emptyText: { en: 'The source is not described yet.' } })],
    { source: null },
  );
  try {
    const held = page.container.querySelector('[data-testid="file-text-unaddressed"]');
    expect(held?.textContent).toBe('The source is not described yet.');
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

test('a table preserves projected row order and uses its source relation for links and older rows', async () => {
  const declaration = section('keys', 'table', {
    path: 'parts',
    rowSource: {
      path: 'related', key: 'position', fields: { position: 'node.position', key: 'node.node.label' },
    },
    columns: [{ label: { en: 'Key' }, path: 'key' }, { label: { en: 'Position' }, path: 'position', format: 'number' }],
  });
  const related = { edges: [{ node: { position: 1, node: entity('tenant', 'tenant') } }], totalCount: 1 };
  const orders = [
    [{ position: 0, key: 'lower(name)' }, { position: 1, key: 'tenant' }, { position: 2, key: 'length(name)' }],
    [{ position: 0, key: 'lower(name)' }],
    null,
  ];
  for (const parts of orders) {
    const page = await renderPage([declaration], { keys: { parts, related: parts?.length === 1 ? { edges: [] } : related } });
    try {
      const rows = [...page.container.querySelectorAll('tbody tr')];
      expect(rows.map(row => row.querySelector('td')?.textContent)).toEqual(parts?.map(part => part.key) ?? ['tenant']);
      expect([...page.container.querySelectorAll('tbody a')].map(link => link.textContent))
        .toEqual(parts?.length === 1 ? [] : ['tenant']);
    } finally { await page.close(); }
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

    expect(withOrder.reloads).toEqual([{ rows_orderBy: [{ field: 'label', direction: 'ASC' }], rows_after: null }]);
    await act(async () => { sort.click(); });
    expect(withOrder.reloads).toEqual([{ rows_orderBy: [{ field: 'label', direction: 'ASC' }], rows_after: null }, { rows_orderBy: [{ field: 'label', direction: 'DESC' }], rows_after: null }]);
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
    expect(page.reloads).toEqual([{ records_where: { language: { _eq: 'typescript' } }, records_after: null }]);
    expect((page.container.querySelector('[data-testid="table-facet-language-typescript"]') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true');
  } finally {
    await page.close();
  }
});

test('a facet whose value the graph does not hold names it in the reader\'s language', async () => {
  // A group whose key is null is not a blank before its count: «(1 380)» under «Язык» left the reader guessing what the
  // entries are (ALX-3404). The words come from the catalogue, so both languages name them.
  const sections = [section('records', 'table', { path: 'instances', facets: [{ field: 'class', label: { en: 'Class' }, path: 'facets.groupBy' }], columns: [{ label: { en: 'Path' }, path: 'node.label' }] }, { query: 'instances(where: $records_where, first: $records_first, after: $records_after)' })];
  const data = { records: { instances: { totalCount: 2, pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: entity('1', 'a.ts') }] }, facets: { groupBy: [{ key: null, count: 1380 }, { key: 'code', count: 2 }] } } };
  const count = (language: string): string => new Intl.NumberFormat(language).format(1380);
  const english = await renderPage(sections, data);
  try {
    const empty = english.container.querySelector('[data-testid="table-facet-class-null"]') as HTMLButtonElement;
    expect(empty.textContent).toBe(`value not stated (${count('en')})`);
    expect((english.container.querySelector('[data-testid="table-facet-class-code"]') as HTMLButtonElement).textContent).toBe(`code (${new Intl.NumberFormat('en').format(2)})`);
    await act(async () => { empty.click(); });
    expect(english.reloads).toEqual([{ records_where: { class: { _eq: null } }, records_after: null }]);
  } finally {
    await english.close();
  }
  const previous = i18n.resolvedLanguage ?? 'en';
  try {
    await i18n.changeLanguage('ru');
    const russian = await renderPage(sections, data, { language: 'ru' });
    try {
      expect((russian.container.querySelector('[data-testid="table-facet-class-null"]') as HTMLButtonElement).textContent).toBe(`значение не указано (${count('ru')})`);
    } finally {
      await russian.close();
    }
  } finally {
    await i18n.changeLanguage(previous);
  }
});

test('a facet group whose key is empty or absent is named the same way', async () => {
  // The label belongs to the absence of a value, not to one shape of it: a group the graph groups by an empty string,
  // or one whose key the answer omits, left the reader with the same bare count (ALX-3404). The graph's own answer for
  // a field it holds no value for is a JSON `null`, which the case above pins; these are the two other shapes a
  // grouping's key can arrive in, and they take the same words.
  const sections = [section('records', 'table', { path: 'instances', facets: [{ field: 'class', label: { en: 'Class' }, path: 'facets.groupBy' }], columns: [{ label: { en: 'Path' }, path: 'node.label' }] }, { query: 'instances(where: $records_where, first: $records_first, after: $records_after)' })];
  const data = { records: { instances: { totalCount: 18, pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: entity('1', 'a.ts') }] }, facets: { groupBy: [{ key: '', count: 7 }, { key: undefined, count: 9 }, { key: 'code', count: 2 }] } } };
  const count = (n: number): string => new Intl.NumberFormat('en').format(n);
  const page = await renderPage(sections, data);
  try {
    const emptyString = page.container.querySelector('[data-testid="table-facet-class-"]') as HTMLButtonElement;
    const absent = page.container.querySelector('[data-testid="table-facet-class-undefined"]') as HTMLButtonElement;
    expect(emptyString.textContent).toBe(`value not stated (${count(7)})`);
    expect(absent.textContent).toBe(`value not stated (${count(9)})`);
    expect((page.container.querySelector('[data-testid="table-facet-class-code"]') as HTMLButtonElement).textContent).toBe(`code (${count(2)})`);
    // A group whose key the answer omits is not a pressed filter: no filter is active, so nothing was chosen by the reader.
    expect(emptyString.getAttribute('aria-pressed')).toBe('false');
    expect(absent.getAttribute('aria-pressed')).toBe('false');
    await act(async () => { emptyString.click(); });
    expect(page.reloads).toEqual([{ records_where: { class: { _eq: '' } }, records_after: null }]);
    // The chosen group is the one pressed; the others are not, whatever shape their key has.
    expect((page.container.querySelector('[data-testid="table-facet-class-"]') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('true');
    expect((page.container.querySelector('[data-testid="table-facet-class-code"]') as HTMLButtonElement).getAttribute('aria-pressed')).toBe('false');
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
    expect(page.container.querySelector('[role="tabpanel"] > div')?.getAttribute('class')).toBeNull();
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

test('the dependency graph says nothing in the catalogue\'s selection mode, its title with it (ALX-3148, item 3)', async () => {
  const held = [section('dependencies', 'dependencies', {}, { title: { en: 'Dependency graph', ru: 'Граф зависимостей' } })];
  const data = { dependencies: { kinds: [{ id: 'k1', name: 'data.table', label: 'Table', area: 'code' }] } };
  const choosing = await renderPage(held, data, { choosing: true });
  try {
    // The panel that presses «К настройке запуска» owns the foot of the window: no graph and no heading stand under it.
    expect(choosing.container.querySelector('[data-section="dependencies"]')).toBeNull();
    expect(choosing.container.textContent).not.toContain('Dependency graph');
  } finally {
    await choosing.close();
  }
  const reading = await renderPage(held, data, { choosing: false });
  try {
    expect(reading.container.querySelector('[data-section="dependencies"]')).not.toBeNull();
    expect(reading.container.textContent).toContain('Dependency graph');
  } finally {
    await reading.close();
  }
});

test('a pressed node opens the page the server named for it', () => {
  expect(linkOfNode({ n1: '/e/a.b/1' }, { id: 'n1' })).toBe('/e/a.b/1');
  expect(linkOfNode({ n1: '/e/a.b/1' }, { id: 'other', modelRef: 'n1' })).toBe('/e/a.b/1');
  expect(linkOfNode({}, { id: 'n9' })).toBeUndefined();
});

test('a section the template puts behind a press stands collapsed for every reader and opens on a press', async () => {
  // The template's own secondary layer (madarch-47vw.20): a raw field dump or a relation list the page states in the
  // reader's words stands behind its title for every role, and a press opens it — nothing is dropped from the page.
  const held = section('details', 'details', { path: 'details' }, { title: { en: 'Details', ru: 'Сведения' }, collapsed: true });
  const data = { details: { details: [{ name: 'path', type: 'text', key: false, value: 'db/schema.sql', contested: false, assertions: [] }] } };
  for (const role of ['everything', 'analyst']) {
    const page = await renderPage([held], data, { role });
    try {
      const collapsed = page.container.querySelector('[data-testid="collapsed-section"]');
      expect(collapsed?.getAttribute('data-section-id')).toBe('details');
      expect(collapsed?.querySelector('summary')?.textContent).toBe('Details');
      expect(collapsed?.hasAttribute('open')).toBe(false);
      expect(collapsed?.textContent).toContain('db/schema.sql');
    } finally {
      await page.close();
    }
  }
});

test('the press a page draws is announced by the title of the section it holds, in the reader\'s language', async () => {
  // The app draws a collapsed section as React's own disclosure (madarch-47vw.20, ALX-2784): the press a reader meets is
  // the `<summary>` the browser announces, so its accessible name is the section's title and never empty, and the page
  // states no aria-label that would replace it.
  const accessibleName = (element: Element): string => {
    const labelledby = element.getAttribute('aria-labelledby');
    if (labelledby !== null) return labelledby.split(/\s+/).map((id) => element.ownerDocument.getElementById(id)?.textContent?.trim() ?? '').filter((one) => one !== '').join(' ');
    const label = element.getAttribute('aria-label');
    if (label !== null && label.trim() !== '') return label.trim();
    const summary = element.querySelector('summary');
    return (summary ?? element).textContent?.trim() ?? '';
  };
  const held = section('details', 'details', { path: 'details' }, { title: { en: 'Graph record', ru: 'Запись графа' }, collapsed: true });
  const data = { details: { details: [{ name: 'path', type: 'text', key: false, value: 'db/schema.sql', contested: false, assertions: [] }] } };
  for (const [language, words] of [['en', 'Graph record'], ['ru', 'Запись графа']] as const) {
    const page = await renderPage([held], data, { language });
    try {
      const disclosure = page.container.querySelector('[data-testid="collapsed-section"]');
      expect(disclosure).not.toBeNull();
      expect(disclosure?.querySelector('summary')).not.toBeNull();
      expect(accessibleName(disclosure!)).toBe(words);
      expect(disclosure?.getAttribute('aria-label')).toBeNull();
      expect(disclosure?.getAttribute('aria-labelledby')).toBeNull();
      expect(disclosure?.hasAttribute('open')).toBe(false);
    } finally {
      await page.close();
    }
  }
  // ALX-2806, finding 4: a blank translation is no word, and the words beside it are the press the reader reads. The
  // template's validation reads the same selection, so a title it accepted is a title the page can draw.
  for (const [title, language, words] of [
    [{ en: 'Graph record', ru: '   ' }, 'ru', 'Graph record'],
    [{ en: 'Graph record', ru: '' }, 'ru', 'Graph record'],
    [{ en: 'Graph record' }, 'ru', 'Graph record'],
    [{ en: '   ', ru: 'Запись графа' }, 'en', 'Запись графа'],
  ] as const) {
    const blank = section('details', 'details', { path: 'details' }, { title, collapsed: true });
    const page = await renderPage([blank], data, { language });
    try {
      const disclosure = page.container.querySelector('[data-testid="collapsed-section"]');
      expect(disclosure).not.toBeNull();
      expect(disclosure?.hasAttribute('open')).toBe(false);
      expect(accessibleName(disclosure!)).toBe(words);
      expect(disclosure?.querySelector('summary')?.textContent?.trim()).toBe(words);
    } finally {
      await page.close();
    }
  }
  // A section a template never titled stands open: the page draws no press it has no word for.
  const untitled = section('outgoing', 'relations', { path: 'outgoing' }, { roles: { open: ['analyst'] } });
  const page = await renderPage([untitled], { outgoing: { edges: [], totalCount: 0 } }, { role: 'engineer' });
  try {
    expect(page.container.querySelector('[data-testid="collapsed-section"]')).toBeNull();
    expect(page.container.querySelector('details')).toBeNull();
    expect(page.container.querySelector('summary')).toBeNull();
  } finally {
    await page.close();
  }
});

test('a collapsed diagram states its title once and a nameless one no English label', async () => {
  // The page names a collapsed section on its press, and the diagram's own bar does not state the same heading again
  // (madarch-47vw.39): one word for one thing.
  const named = section('diagram', 'diagram', { variant: 'erd' }, { title: { en: 'Database schema', ru: 'Схема базы данных' }, collapsed: true });
  const page = await renderPage([named], {}, { language: 'ru' });
  try {
    const held = page.container.querySelector('[data-section="diagram"]')!;
    expect(held.querySelector('summary')?.textContent).toBe('Схема базы данных');
    expect([...held.querySelectorAll('h2')].map((one) => one.textContent)).toEqual(['Схема базы данных']);
  } finally {
    await page.close();
  }
  // A diagram section the template never titles states no English fallback on the page: the full-screen dialog names it in
  // the reader's language, and the page states no heading it has no word for (madarch-47vw.39).
  const untitled = section('diagram', 'diagram', { variant: 'erd' });
  const second = await renderPage([untitled], {}, { language: 'ru' });
  try {
    expect([...second.container.querySelectorAll('[data-section="diagram"] summary, [data-section="diagram"] h2')]).toHaveLength(0);
    expect(second.container.textContent).not.toContain('Archify ERD');
  } finally {
    await second.close();
  }
});

test('the page\'s own fields and the graph\'s dump stand under words of their own, in every language', async () => {
  // A page that writes its own summary does not state the same heading twice: the dump behind the press is named for what
  // it is, in the reader's language (ALX-2703, finding 1).
  const sections = [
    section('facts', 'facts', { rows: [{ label: { en: 'Name', ru: 'Название' }, path: 'name' }] }, { title: { en: 'Details', ru: 'Сведения' } }),
    section('details', 'details', { path: 'details' }, { title: { en: 'Graph record', ru: 'Запись графа' }, collapsed: true }),
  ];
  const data = {
    facts: { name: 'app' },
    details: { details: [{ name: 'name', type: 'text', key: true, value: 'app', contested: false, assertions: [] }] },
  };
  for (const [language, words] of [['en', ['Details', 'Graph record']], ['ru', ['Сведения', 'Запись графа']]] as const) {
    const page = await renderPage(sections, data, { language });
    try {
      const headings = [...page.container.querySelectorAll('[data-testid="page"] h2')].map((one) => one.textContent);
      expect(headings).toEqual([...words]);
      // The dump's own fields stand under its press, not on the first screen beside the page's summary.
      const dump = page.container.querySelector('[data-section="details"]');
      expect(dump?.querySelector('summary')?.textContent).toBe(words[1]);
      expect(dump?.textContent).toContain('Name');
    } finally {
      await page.close();
    }
  }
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

test('the details block hangs a source on the rows that have one, never over the rows without', async () => {
  // A chip above the block states one source for every row under it, so a row the graph states nothing of wears none of
  // another row's provenance: the source stands on the row that has it (madarch-47vw.39).
  const evidence = [{ target: { id: 'file', kind: 'demo.file', label: 'src/model.ts' }, locator: { lineStart: 12 } }];
  const withSource = { source: { id: 'file-index', label: 'file-index' }, selected: true, evidence };
  const mixed = await renderPage([section('details', 'details', { path: 'details' })], {
    details: { details: [
      { name: 'first_value', type: 'integer', value: 2, assertions: [withSource] },
      { name: 'second_value', type: 'text', value: 'b', assertions: [] },
    ] },
  });
  try {
    expect(mixed.container.querySelectorAll('[data-testid="provenance-chip"]')).toHaveLength(1);
    expect(mixed.container.querySelector('[data-testid="details"] [data-testid="provenance-chip"]')).not.toBeNull();
  } finally {
    await mixed.close();
  }
  // Rows that agree on one source keep the one chip above them: a reader reads the source once, not row after row.
  const agreed = await renderPage([section('details', 'details', { path: 'details' })], {
    details: { details: [
      { name: 'first_value', type: 'integer', value: 2, assertions: [withSource] },
      { name: 'second_value', type: 'integer', value: 3, assertions: [withSource] },
    ] },
  });
  try {
    expect(agreed.container.querySelectorAll('[data-testid="provenance-chip"]')).toHaveLength(1);
    expect(agreed.container.querySelector('[data-testid="details"] [data-testid="provenance-chip"]')).toBeNull();
  } finally {
    await agreed.close();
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
    const source = page.container.querySelector('[data-testid="provenance-chip"]')?.textContent ?? '';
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

/**
 * The page's way into its entity's journal (madarch-47vw.23): the template says where it stands, because a reader of a
 * database opens its documentation, not the agent's working record — and the journal stays one press away.
 */
test('the template decides where the journal link stands', async () => {
  const journal = { kind: 'a.b', id: 'one', open: false };
  const page = (container: HTMLElement): Element | null => container.firstElementChild;
  const top = await renderPage([section('header', 'header', { titlePath: 'label' })], { header: { label: 'Write' } }, {}, { journal, journalLink: 'top' });
  try {
    expect(top.container.querySelector('[data-journal="navigation"] a')?.getAttribute('href')).toBe('/e/a.b/one?view=journal');
    expect(page(top.container)?.firstElementChild?.getAttribute('data-journal')).toBe('navigation');
  } finally { await top.close(); }
  const bottom = await renderPage([section('header', 'header', { titlePath: 'label' })], { header: { label: 'Write' } }, {}, { journal, journalLink: 'bottom' });
  try {
    expect(bottom.container.querySelector('[data-journal="navigation"]')).not.toBeNull();
    expect(page(bottom.container)?.firstElementChild?.getAttribute('data-journal')).toBeNull();
    expect(page(bottom.container)?.lastElementChild?.getAttribute('data-journal')).toBe('navigation');
  } finally { await bottom.close(); }
  const none = await renderPage([section('header', 'header', { titlePath: 'label' })], { header: { label: 'Write' } }, {}, { journal, journalLink: 'none' });
  try {
    expect(none.container.querySelector('[data-journal="navigation"]')).toBeNull();
  } finally { await none.close(); }
});

/**
 * The databases list's counters on two pages of results (madarch-47vw.23): each row states its own database's amounts,
 * and a row whose tables the page cut says so instead of a smaller number. The second page is read by asking the same
 * section again with the cursor the first page answered.
 */
test('a counting list keeps every row its own amount across two pages of results', async () => {
  const database = (label: string, indexes: { totalCount: number }[], total: number): Record<string, unknown> => ({
    node: { ...entity(label, label), kind: 'demo.store', tables: { totalCount: total, edges: indexes.map((one) => ({ node: { indexes: one } })) } },
  });
  const columns = [
    { label: { en: 'Database' }, path: 'node.label' },
    { label: { en: 'Tables' }, path: 'node.tables.totalCount', format: 'number' },
    { label: { en: 'Indexes' }, path: 'node.tables', total: { of: 'node.indexes.totalCount', completePath: 'node.tables.totalCount' }, format: 'number' },
  ];
  const sectionOf = section('records', 'table', { path: 'instances', pageSize: 2, columns }, { query: 'instances(first: 2, after: $records_after)' });
  const first = await renderPage([sectionOf], { records: { instances: {
    totalCount: 4, pageInfo: { hasNextPage: true, endCursor: 'c2' },
    edges: [database('one', [{ totalCount: 2 }, { totalCount: 3 }], 2), database('two', [{ totalCount: 1 }], 7)],
  } } });
  try {
    const rows = [...first.container.querySelectorAll('tbody tr')].map((held) => [...held.querySelectorAll('td')].map((cell) => cell.textContent));
    expect(rows).toEqual([['one', '2', '5'], ['two', '7', '']]);
    expect(first.container.textContent).toContain('1–2 / 4');
    const next = [...first.container.querySelectorAll('button')].find((one) => one.textContent === '→');
    expect(next?.disabled).toBe(false);
    await act(async () => { (next as HTMLButtonElement).click(); });
    expect(first.reloads).toEqual([{ records_after: 'c2' }]);
  } finally { await first.close(); }
  const second = await renderPage([sectionOf], { records: { instances: {
    totalCount: 4, pageInfo: { hasNextPage: false, endCursor: 'c4' },
    edges: [database('three', [{ totalCount: 4 }], 1), database('four', [{ totalCount: 0 }, { totalCount: 2 }, { totalCount: 0 }], 3)],
  } } });
  try {
    const rows = [...second.container.querySelectorAll('tbody tr')].map((held) => [...held.querySelectorAll('td')].map((cell) => cell.textContent));
    // The second page states its own rows' amounts, and its last page draws no further page.
    expect(rows).toEqual([['three', '1', '4'], ['four', '3', '2']]);
    expect(second.container.querySelector('[data-testid="table"]')).not.toBeNull();
    expect([...second.container.querySelectorAll('button')].some((one) => one.textContent === '→')).toBe(false);
  } finally { await second.close(); }
});

test('directed relations merge sources in direction order without invented evidence', async () => {
  const page = await renderPage([section('relations', 'relations', { sources: [
    { path: 'incoming', direction: 'incoming' }, { path: 'outgoing', direction: 'outgoing' }, { path: 'self', direction: 'self' },
  ], showDirection: true, columns: [{ label: { en: 'Constraint' }, path: 'node.name' }], sourcePath: 'node.evidence', unspecified: { en: 'Not stated' } })], {
    relations: { incoming: { edges: [{ node: { name: 'B' } }] }, outgoing: { edges: [{ node: { name: 'A' } }] }, self: { edges: [{ node: { name: 'C' } }] } },
  });
  try {
    const rows = [...page.container.querySelectorAll('[data-testid="directed-relations"] tbody tr')];
    expect(rows.map(row => row.textContent)).toEqual(['Outgoing ↗ANot stated', 'Incoming ↙BNot stated', 'Self ↺CNot stated']);
  } finally { await page.close(); }
});

test('directed relation list links both ways and omits a truly empty section', async () => {
  const params = { layout: 'list', sources: [{ path: 'outgoing', direction: 'outgoing' }, { path: 'incoming', direction: 'incoming' }] };
  const page = await renderPage([section('relations', 'relations', params)], { relations: {
    outgoing: { edges: [{ node: { to: { id: 'a', kind: 'doc', label: 'Service' } } }] },
    incoming: { edges: [{ node: { from: { id: 'b', kind: 'doc', label: 'Document' } } }] },
  } });
  try {
    expect(page.container.textContent).toContain('Outgoing ↗');
    expect(page.container.textContent).toContain('Incoming ↙');
    expect([...page.container.querySelectorAll('a')].map(a => a.textContent)).toEqual(['Service', 'Document']);
    expect(page.container.querySelector('table')).toBeNull();
  } finally { await page.close(); }
  const empty = await renderPage([section('relations', 'relations', params)], { relations: { outgoing: { edges: [] }, incoming: { edges: [] } } });
  try { expect(empty.container.querySelector('[data-section="relations"]')).toBeNull(); } finally { await empty.close(); }
});

test('directed list pages its two sources independently', async () => {
  const page = await renderPage([section('mentions', 'relations', { layout: 'list', sources: [
    { path: 'outgoing', direction: 'outgoing', after: 'mentions_out_after' },
    { path: 'incoming', direction: 'incoming', after: 'mentions_in_after' },
  ] })], { mentions: {
    outgoing: { totalCount: 7, pageInfo: { hasNextPage: true, endCursor: 'out-cursor' }, edges: [{ node: { to: { id: 'a', kind: 'doc', label: 'A' } } }] },
    incoming: { totalCount: 8, pageInfo: { hasNextPage: true, endCursor: 'in-cursor' }, edges: [{ node: { from: { id: 'b', kind: 'doc', label: 'B' } } }] },
  } });
  try {
    const outgoing = page.container.querySelector('button[aria-label="Outgoing ↗ Next page"]') as HTMLButtonElement;
    const incoming = page.container.querySelector('button[aria-label="Incoming ↙ Next page"]') as HTMLButtonElement;
    expect(outgoing).not.toBeNull(); expect(incoming).not.toBeNull();
    await act(async () => { outgoing.click(); incoming.click(); });
    expect(page.reloads).toEqual([{ mentions_out_after: 'out-cursor' }, { mentions_in_after: 'in-cursor' }]);
  } finally { await page.close(); }
});

test('an emptied later relation page retains its previous button', async () => {
  const sections = [section('mentions', 'relations', { layout: 'list', omitEmpty: true, sources: [{ path: 'outgoing', direction: 'outgoing', after: 'mentions_after' }] })];
  const data = { mentions: { outgoing: { totalCount: 6, pageInfo: { hasNextPage: true, endCursor: 'cursor' }, edges: [{ node: { to: { id: 'a', kind: 'doc', label: 'A' } } }] } } };
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const reloads: Record<string, unknown>[] = [];
  const runtime = { base: '', language: 'en', busy: false, variables: {}, product: 'Madarch', navigation: null, pageName: null, role: 'everything', open: () => undefined, reload: (vars: Record<string, unknown>) => { reloads.push(vars); } };
  try {
    await act(async () => root.render(createElement(PageView, { composition: compositionOf(sections), data, runtime })));
    await act(async () => (container.querySelector('button[aria-label="Outgoing ↗ Next page"]') as HTMLButtonElement).click());
    const empty = { mentions: { outgoing: { totalCount: 5, pageInfo: { hasNextPage: false, endCursor: null }, edges: [] } } };
    await act(async () => root.render(createElement(PageView, { composition: compositionOf(sections), data: empty, runtime })));
    const previous = container.querySelector('button[aria-label="Outgoing ↗ Previous page"]') as HTMLButtonElement;
    expect(previous).not.toBeNull();
    await act(async () => previous.click());
    expect(reloads).toEqual([{ mentions_after: 'cursor' }, { mentions_after: null }]);
  } finally { await act(async () => root.unmount()); container.remove(); }
});

test('directed relations say when a source page the graph cut holds more rows', async () => {
  const page = await renderPage([section('relations', 'relations', { sources: [{ path: 'outgoing', direction: 'outgoing' }], showDirection: true, columns: [{ label: { en: 'Constraint' }, path: 'node.name' }] })], {
    relations: { outgoing: { totalCount: 9, pageInfo: { hasNextPage: true, endCursor: 'c' }, edges: [{ node: { name: 'A' } }, { node: { name: 'B' } }] } },
  });
  try {
    expect(page.container.querySelectorAll('[data-testid="directed-relations"] tbody tr')).toHaveLength(2);
    expect(page.container.querySelector('[data-testid="relations-cut"]')?.textContent).toBe('Showing 2 of 9. Additional relations are not available in this table.');
  } finally { await page.close(); }
});

test('a relation page shorter than the whole count is said, and a count the graph did not state is not made up', async () => {
  const counted = await renderPage([section('relations', 'relations', { sources: [{ path: 'outgoing', direction: 'outgoing' }], showDirection: true, columns: [{ label: { en: 'Constraint' }, path: 'node.name' }] })], {
    relations: { outgoing: { totalCount: 9, edges: [{ node: { name: 'A' } }, { node: { name: 'B' } }] } },
  });
  try {
    expect(counted.container.querySelectorAll('[data-testid="directed-relations"] tbody tr')).toHaveLength(2);
    expect(counted.container.querySelector('[data-testid="relations-cut"]')?.textContent).toBe('Showing 2 of 9. Additional relations are not available in this table.');
  } finally { await counted.close(); }

  const uncounted = await renderPage([section('relations', 'relations', { sources: [{ path: 'outgoing', direction: 'outgoing' }], showDirection: true, columns: [{ label: { en: 'Constraint' }, path: 'node.name' }] })], {
    relations: { outgoing: { pageInfo: { hasNextPage: true, endCursor: 'c' }, edges: [{ node: { name: 'A' } }, { node: { name: 'B' } }] } },
  });
  try {
    const said = uncounted.container.querySelector('[data-testid="relations-cut"]')?.textContent ?? '';
    expect(said).not.toContain('of 0');
    expect(said).toBe('Showing 2 relations. The graph names no whole count, so more may exist.');
  } finally { await uncounted.close(); }
});

test('a relation section whose page read nothing but was cut keeps its warning', async () => {
  const page = await renderPage([section('relations', 'relations', { sources: [{ path: 'outgoing', direction: 'outgoing' }], showDirection: true, columns: [{ label: { en: 'Constraint' }, path: 'node.name' }] })], {
    relations: { outgoing: { totalCount: 3, pageInfo: { hasNextPage: false, endCursor: null }, edges: [] } },
  });
  try {
    expect(page.container.querySelector('[data-testid="relations-cut"]')?.textContent).toBe('Showing 0 of 3. Additional relations are not available in this table.');
  } finally { await page.close(); }
});

test('a column whose own value is empty still stands for the words it joins', async () => {
  const page = await renderPage([section('records', 'table', { path: 'instances', columns: [
    { label: { en: 'Type' }, path: 'node.type', parts: [{ label: { en: '' }, path: 'node.check', values: { c1: { en: 'CHECK c1' } } }] },
  ] })], { records: { instances: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: { check: 'c1' } }] } } });
  try {
    expect(page.container.querySelectorAll('thead th')).toHaveLength(1);
    expect(page.container.querySelector('tbody td')?.textContent).toBe('CHECK c1');
  } finally { await page.close(); }
});

test('a search the reader emptied the table with keeps its field', async () => {
  const page = await renderPage(
    [section('records', 'table', { path: 'instances', searchField: 'label', searchInHeader: true, filterFields: [{ field: 'label', label: { en: 'Label' } }], columns: [{ label: { en: 'Label' }, path: 'node.label' }] }, { query: 'instances(where: $records_where, first: $records_first, after: $records_after)' })],
    { records: { instances: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, edges: [] } } },
  );
  try {
    expect(page.container.querySelector('[data-testid="table-search"]')).not.toBeNull();
    expect(page.container.querySelector('[data-testid="table-empty"]')).not.toBeNull();
  } finally { await page.close(); }
});

test('a plain list of links stays one run with its separators', async () => {
  const page = await renderPage([section('records', 'table', { path: 'instances', columns: [
    { label: { en: 'Columns' }, path: 'node.columns', format: 'links' },
  ] })], { records: { instances: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: { columns: { edges: [{ node: entity('a', 'alpha') }, { node: entity('b', 'beta') }] } } }] } } });
  try {
    const cell = page.container.querySelector('tbody td');
    expect(cell?.textContent).toBe('alpha, beta');
    expect([...(cell?.children ?? [])].every(child => child.tagName === 'A')).toBe(true);
  } finally { await page.close(); }
});

test('a directed relation source cell draws the address the graph states and nothing else', async () => {
  const page = await renderPage([section('relations', 'relations', { sources: [{ path: 'outgoing', direction: 'outgoing' }], showDirection: true, columns: [{ label: { en: 'Constraint' }, path: 'node.name' }], sourcePath: 'node.assertions.0', unspecified: { en: 'Not stated' } })], {
    relations: { outgoing: { edges: [
      { node: { name: 'A', assertions: [{ evidence: [{ locator: { repository: 'acme/shop', path: 'db/schema.sql', lineStart: 12, lineEnd: 12 }, targetUid: 'u1' }], source: { id: 's1', kind: 'system.unit', label: 'db-schema' } }] } },
      { node: { name: 'B', assertions: [] } },
    ] } },
  });
  try {
    const cells = page.container.querySelectorAll('[data-testid="directed-relations"] tbody tr');
    expect(cells[0]?.textContent).toContain('db/schema.sql:12');
    // The address itself is the evidence: a link to the producer alone would not open the line (ALX-3037).
    const address = [...(cells[0]?.querySelectorAll('a') ?? [])].map(link => link.getAttribute('href'));
    expect(address).toContain('/p/source-evidence?repo=acme%2Fshop&path=db%2Fschema.sql&line=12&end=12&evidenceTarget=u1#L12');
    expect(cells[1]?.textContent).toContain('Not stated');
    expect(cells[1]?.textContent).not.toContain('db/schema.sql');
    expect(cells[1]?.querySelector('a')).toBeNull();
  } finally { await page.close(); }
});

test('the search input of a table stands in its own header row', async () => {
  const page = await renderPage(
    [section('records', 'table', { path: 'instances', searchField: 'label', searchInHeader: true, filterFields: [{ field: 'label', label: { en: 'Label' } }], columns: [{ label: { en: 'Label' }, path: 'node.label' }] }, { query: 'instances(where: $records_where, first: $records_first, after: $records_after)' })],
    { records: { instances: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: entity('1', 'one') }] } } },
  );
  try {
    const search = page.container.querySelector('[data-testid="table-search"]');
    expect(search).not.toBeNull();
    expect(search?.closest('table')).toBeNull();
    expect(page.container.querySelector('thead th')?.textContent).toBe('Label');
    expect(page.container.querySelector('[data-testid="table-find"]')).toBeNull();
  } finally {
    await page.close();
  }
});

test('table cells render entity links, constraints, condition badges, and chips', async () => {
  const field = { node: { id: 'f', kind: 'demo.field', label: 'Field' } };
  const page = await renderPage([section('records', 'table', { path: '.', columns: [
    { label: { en: 'Type' }, path: 'node.type', parts: [{ label: { en: '' }, path: 'node.nullable', values: { false: { en: 'NOT NULL' }, true: { en: 'NULL' } } }] },
    { label: { en: 'Reference' }, path: 'node.target.label', entityPath: 'node.target' },
    { label: { en: 'Flags' }, path: 'node.condition', format: 'badges', badges: [{ label: { en: 'PARTIAL' }, path: 'node.condition', when: 'present' }] },
    { label: { en: 'Fields' }, path: 'node.fields', format: 'chips' },
    { label: { en: 'Destinations' }, path: 'node.fields', format: 'links', distinctLinks: true },
  ] })], { records: { edges: [{ node: { type: 'bigint', nullable: false, target: { id: 't', kind: 'demo.table', label: 'Table' }, condition: 'x > 0', fields: { edges: [field, field] } } }] } });
  try {
    const cells = page.container.querySelectorAll('tbody td');
    expect(cells[0]?.textContent).toBe('bigint · NOT NULL');
    expect(cells[1]?.querySelector('a')?.getAttribute('href')).toBe('/e/demo.table/t');
    expect(cells[2]?.textContent).toContain('PARTIAL');
    expect(cells[3]?.querySelector('a')?.getAttribute('href')).toBe('/e/demo.field/f');
    expect(cells[3]?.querySelectorAll('a')).toHaveLength(2);
    expect(cells[4]?.querySelectorAll('a')).toHaveLength(1);
  } finally { await page.close(); }
});

test('stats strip selects a count from navigation by kind and preserves missing values', async () => {
  const page = await renderPage([section('stats', 'stats-strip', { counters: [
    { label: { en: 'Tables' }, path: 'navigation.kinds', kind: 'demo.table' },
    { label: { en: 'Missing' }, path: 'navigation.kinds', kind: 'demo.missing' },
  ] })], { stats: { navigation: { kinds: [{ kind: 'demo.table', count: 12 }] } } });
  try {
    expect(page.container.querySelector('[data-testid="stats-strip"]')?.textContent).toContain('Tables12');
    expect(page.container.querySelector('[data-testid="stats-strip"]')?.textContent).toContain('Missing—');
  } finally { await page.close(); }
});

test('compact sections render linked provenance, metadata, counters, and relation chips', async () => {
  const page = await renderPage([
    section('header', 'header', { titlePath: 'label', provenancePath: 'origin', 'metadata-line': [{ label: { en: 'Rows' }, path: 'count', format: 'number' }] }),
    section('stats', 'stats-strip', { counters: [{ label: { en: 'Items' }, path: 'count' }] }),
    section('relations', 'relations', { path: '.', edge: 'contains', layout: 'chips' }),
  ], {
    header: { label: 'Project', count: 0, origin: {
      source: { label: 'file-index' },
      evidence: [{ target: { id: 'file', kind: 'demo.file', label: 'src/model.ts' }, locator: { lineStart: 12 } }],
      commit: { id: 'change', kind: 'vcs.commit', hash: '0123456789abcdef0123456789abcdef01234567' },
    } },
    stats: { count: 1234 },
    relations: { relationLabel: 'Contains', edges: [{ node: { id: 'part', kind: 'demo.part', label: 'Part' } }] },
  });
  try {
    const metadata = page.container.querySelector('[data-testid="header-metadata"]');
    expect(metadata?.textContent).toContain('Rows');
    expect(metadata?.textContent).toContain('0');
    const proof = metadata?.querySelector('[data-testid="provenance-chip"]');
    expect(proof?.querySelector('a[href="/e/demo.file/file#L12"]')?.textContent).toBe('src/model.ts:12');
    expect(proof?.querySelector('a[href="/e/vcs.commit/change"]')?.textContent).toBe('0123456');
    expect(proof?.textContent).toContain('file-index');
    expect(page.container.querySelector('[data-testid="stats-strip"]')?.textContent).toContain('1,234');
    expect(page.container.querySelector('[data-testid="relation-chips"] a')?.getAttribute('href')).toBe('/e/demo.part/part');
  } finally { await page.close(); }
});

test('empty optional facts do not repeat their provenance', async () => {
  const page = await renderPage([
    section('facts', 'facts', { omitEmpty: true, provenancePath: 'proof', rows: [
      { label: { en: 'Warning' }, path: 'warning', format: 'warning' },
    ] }),
  ], { facts: { warning: [], proof: { selected: true, source: { label: 'extractor' }, evidence: [{ target: { id: 'blob', kind: 'demo.blob', label: 'source.ts' }, locator: { lineStart: 12 } }] } } });
  try {
    expect(page.container.querySelector('[data-testid="provenance-chip"]')).toBeNull();
  } finally { await page.close(); }
});

test('details consolidate agreed provenance and facts show warning reasons with file links', async () => {
  const evidence = [{ target: { id: 'file', kind: 'demo.file', label: 'src/model.ts' }, locator: { lineStart: 12 } }];
  const shared = { source: { label: 'file-index' }, evidence, selected: true };
  const page = await renderPage([
    section('details', 'details', { omitEmpty: true }),
    section('facts', 'facts', { omitEmpty: true, provenancePath: 'proof', rows: [
      { label: { en: 'Status' }, path: 'warning', format: 'warning' },
      { label: { en: 'Optional' }, path: 'unset' },
    ] }),
  ], {
    details: { details: [
      { name: 'first_value', value: 2, assertions: [shared] },
      { name: 'second_value', value: 3, assertions: [shared] },
      { name: 'empty_value', value: null, assertions: [] },
      { name: 'disputed_value', value: 'a', contested: true, assertions: [
        { ...shared, value: 'a' }, { source: { label: 'manual' }, value: 'b' },
      ] },
    ] },
    facts: { warning: 'src/model.ts:12: unsupported operator class on index term_prefix: text_pattern_ops', proof: shared },
  });
  try {
    expect(page.container.querySelectorAll('[data-testid="detail-source"]')).toHaveLength(1);
    expect(page.container.querySelector('[data-testid="detail-source"]')?.textContent).toContain('manual');
    expect(page.container.textContent).toContain('First value');
    expect(page.container.textContent).not.toContain('empty_value');
    expect(page.container.textContent).not.toContain('Optional');
    expect(page.container.querySelector('[data-testid="facts"] [role="alert"]')?.textContent)
      .toContain('src/model.ts:12: unsupported operator class on index term_prefix: text_pattern_ops');
    expect(page.container.querySelector('[data-testid="facts"] [role="alert"] a')?.getAttribute('href')).toBe('/e/demo.file/file#L12');
  } finally { await page.close(); }
});

/**
 * A picture whose template names the links it needs (`hideWhenEmpty`, ALX-3114): a column with no foreign key, no
 * reference and no index draws no frame and no heading over nothing, and a column with one link draws both.
 */
test('a picture a template shows only while links exist takes its title with it', async () => {
  const links = section('links', 'diagram', { depth: 1, hideWhenEmpty: ['refersTo', 'referredBy', 'inIndex'] }, { title: { en: 'Column links' } });
  const absent = await renderPage([links], { links: { id: ID, refersTo: { totalCount: 0 }, referredBy: { totalCount: 0 }, inIndex: { totalCount: 0 } } });
  try {
    expect(absent.container.querySelector('[data-section="links"]')).toBeNull();
    expect(absent.container.textContent).not.toContain('Column links');
    expect(absent.container.querySelector('.diagram-frame')).toBeNull();
  } finally {
    await absent.close();
  }
  const held = await renderPage([links], { links: { id: ID, refersTo: { totalCount: 1 }, referredBy: { totalCount: 0 }, inIndex: { totalCount: 1 } } });
  try {
    expect(held.container.querySelector('[data-section="links"]')).not.toBeNull();
    expect(held.container.textContent).toContain('Column links');
    expect(held.container.querySelector('.diagram-frame')).not.toBeNull();
  } finally {
    await held.close();
  }
});
