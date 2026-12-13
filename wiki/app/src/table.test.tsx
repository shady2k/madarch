/** Graph-backed member links, anchors and typed table filters (madarch-64o5.135). */
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { readFileSync } from 'node:fs';
import { composePage, readTemplate, splitResponse, type Bootstrap } from '../../../src/page-contract/index.js';
GlobalRegistrator.register({ url: 'http://localhost/e/sample.reader/owner' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { TableSection } = await import('./components/table.js');
const { formatValue } = await import('./components/format.js');
await import('./i18n.js');
afterAll(() => { GlobalRegistrator.unregister(); });

test('the composed use-case page renders its steps in numeric order', async () => {
  const templateName = 'use-case';
  const templates = [templateName, 'entity'].map(name => ({
    name, body: readFileSync(new URL(`../../../catalog/templates/pages/${name}.yaml`, import.meta.url), 'utf8'),
  }));
  const declaration = readTemplate(templates[0]!.body, { name: templateName });
  expect(declaration.findings).toEqual([]);
  const kind = declaration.template!.records[0]!;
  expect(kind).toBeDefined();
  const bootstrap: Bootstrap = {
    structureRevision: 'fixture', home: null, catalogueTemplate: 'entity', templates,
    recordTemplates: [{ kind, template: templateName }],
    ownTemplates: [], roles: [], roleLeads: [],
  };
  const page = composePage(bootstrap, { kind, id: 'scenario-1' });
  expect(page.findings).toEqual([]);
  const steps = page.sections.find(section => section.id === 'steps')!;
  expect(steps.query).toContain('orderBy: [{field: "order"}]');
  const ordered = [[1, 'Open report'], [2, 'Inspect chart'], [10, 'Close report']];
  const data = splitResponse(page, { [steps.alias]: {
    edges: ordered.map(([order, action]) => ({ node: { order, action } })),
    totalCount: ordered.length, pageInfo: { hasNextPage: false, endCursor: null },
  } });
  const container = document.createElement('div');
  const root = createRoot(container);
  const context: Parameters<typeof TableSection>[0]['context'] = {
    section: steps, data: data['steps'], variables: page.variables, language: 'en', base: '', busy: false,
    open: () => undefined, reload: () => undefined, renderSection: () => null,
    product: null, navigation: null, pageName: null,
  };
  try {
    await act(async () => { root.render(createElement(TableSection, { context })); });
    expect(Array.from(container.querySelectorAll('tbody tr'), row =>
      Array.from(row.querySelectorAll('td'), cell => cell.textContent))).toEqual(ordered.map(row => row.map(String)));
  } finally { await act(async () => { root.unmount(); }); }
});

for (const typed of [false, true]) test(`${typed ? 'typed edge' : 'related'} members expose stable anchors and linked readers, with an explicit incomplete-list count`, async () => {
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const context = {
    section: { id: 'members', component: 'table', on: 'subject', replace: false, line: 1, alias: 's_members', params: {
      path: '.', rowAnchorPath: 'node.id', rowAnchorPrefix: 'member-', columns: [
        { label: { en: 'Field' }, path: 'node.label' }, { label: { en: 'Readers' }, path: 'node.readers', format: 'links' },
      ],
    } },
    data: { edges: [{ node: { id: 'field-1', kind: 'sample.member', label: 'title', readers: {
      edges: [{ node: typed
        ? { id: 'edge-1', node: { id: 'reader-1', kind: 'sample.reader', label: 'readTitle' } }
        : { id: 'reader-1', kind: 'sample.reader', label: 'readTitle' } }], totalCount: 4,
      pageInfo: { hasNextPage: true, endCursor: 'next' },
    } } }], totalCount: 1, pageInfo: { hasNextPage: false } },
    language: 'en', base: '', busy: false, variables: {}, open: () => undefined, reload: () => undefined,
    renderSection: () => null, product: null, navigation: null, pageName: null,
  } as unknown as Parameters<typeof TableSection>[0]['context'];
  try {
    await act(async () => { root.render(createElement(TableSection, { context })); });
    expect(container.querySelector('#member-field-1')).not.toBeNull();
    expect(container.querySelector('a[href="/e/sample.reader/reader-1"]')?.textContent).toBe('readTitle');
    expect(container.textContent).toContain('Showing 1 of 4');
  } finally { await act(async () => { root.unmount(); }); container.remove(); }
});

test('co-change shares are percentages, not ratios or guessed counts', () => {
  expect(formatValue(25, 'percent', 'en')).toBe('25%');
  expect(formatValue(100 / 3, 'percent', 'en')).toBe('33.3%');
  expect(formatValue(null, 'percent', 'en')).toBe('');
});

/**
 * A column that totals a nested list (madarch-47vw.23): the databases list states the indexes of each database, which
 * the graph only reaches through its tables. A list the page cut draws a dash, never a smaller number, and a column the
 * graph states no field for says so instead of standing empty.
 */
test('a total column requires a known whole count and a number in every row', async () => {
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const row = (tables: readonly { indexes?: { totalCount: number | null } }[], totalCount: number | null): Record<string, unknown> => ({
    node: {
      id: 'db-1', kind: 'demo.store', label: 'shop',
      tables: { totalCount, edges: tables.map((table) => ({ node: { ...table } })) },
    },
  });
  const context = {
    section: { id: 'records', component: 'table', on: 'root', replace: false, line: 1, alias: 's_records', params: {
      path: 'instances', stickyHeader: true, columns: [
        { label: { en: 'Database' }, path: 'node.label' },
        { label: { en: 'Tables' }, path: 'node.tables.totalCount', format: 'number' },
        { label: { en: 'Indexes' }, path: 'node.tables', total: { of: 'node.indexes.totalCount', completePath: 'node.tables.totalCount' }, format: 'number' },
        { label: { en: 'DBMS' }, path: 'node.dbms', unspecified: { en: 'Not stated' } },
      ],
    } },
    data: { instances: { edges: [
      row([{ indexes: { totalCount: 2 } }, { indexes: { totalCount: 3 } }], 2),
      row([{ indexes: { totalCount: 2 } }], 7),
      row([{ indexes: { totalCount: 4 } }, {}], 2),
      row([{ indexes: { totalCount: null } }], 1),
      row([], null),
      row([], 0),
    ], totalCount: 6, pageInfo: { hasNextPage: false } } },
    language: 'en', base: '', busy: false, variables: {}, open: () => undefined, reload: () => undefined,
    renderSection: () => null, product: null, navigation: null, pageName: null,
  } as unknown as Parameters<typeof TableSection>[0]['context'];
  try {
    await act(async () => { root.render(createElement(TableSection, { context })); });
    const rows = [...container.querySelectorAll('tbody tr')].map((held) => [...held.querySelectorAll('td')].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ['shop', '2', '5', 'Not stated'], ['shop', '7', '', 'Not stated'],
      ['shop', '2', '', 'Not stated'], ['shop', '1', '', 'Not stated'],
      ['shop', '', '', 'Not stated'], ['shop', '0', '0', 'Not stated'],
    ]);
    const wrap = container.querySelector('.table-wrap');
    expect(wrap?.className).toContain('table-wrap-sticky');
    expect(wrap?.className).toContain('[&_thead_th]:sticky');
  } finally { await act(async () => { root.unmount(); }); container.remove(); }
});

test('compact table columns hide only empty declarations and keep numeric zero and true badges', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const context = {
    section: { id: 'records', component: 'table', params: { path: '.', columns: [
      { label: { en: 'Name' }, path: 'node.label' },
      { label: { en: 'Count' }, path: 'node.count', format: 'number', hideIfAllEmpty: true },
      { label: { en: 'Optional' }, path: 'node.empty', hideIfAllEmpty: true, unspecified: { en: 'Unspecified' } },
      { label: { en: 'Flags' }, path: 'node', format: 'badges', badges: [
        { label: { en: 'Pinned' }, path: 'node.pinned' },
        { label: { en: 'Archived' }, path: 'node.archived' },
      ] },
    ] } },
    data: { edges: [{ node: { label: 'Note', count: 0, pinned: true, archived: false } }] },
    language: 'en', base: '', open: () => undefined,
  } as unknown as Parameters<typeof TableSection>[0]['context'];
  try {
    await act(async () => { root.render(createElement(TableSection, { context })); });
    expect([...container.querySelectorAll('th')].map(cell => cell.textContent)).toEqual(['Name', 'Count', 'Flags']);
    const number = container.querySelector('td:nth-child(2)');
    expect(number?.textContent).toBe('0');
    expect(number?.classList.contains('tabular-nums')).toBe(true);
    expect(container.querySelector('.ui-badge')?.textContent).toBe('Pinned');
    expect(container.textContent).not.toContain('Archived');
  } finally { await act(async () => { root.unmount(); }); container.remove(); }
});

test('a value-set column reads each row as the words its template states for the token', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const context = {
    section: { id: 'records', component: 'table', params: { path: '.', columns: [
      { label: { en: 'Task' }, path: 'node.label' },
      { label: { en: 'Status' }, path: 'node.status', unspecified: { en: 'Not set' }, values: {
        open: { en: 'Open', ru: 'Открыта' }, in_progress: { en: 'In progress', ru: 'В работе' },
      } },
      { label: { en: 'Priority' }, path: 'node.priority', unspecified: { en: 'Not set' }, values: { p1: { en: 'High', ru: 'Высокий' } } },
    ] } },
    data: { edges: [{ node: { label: 'First', status: 'in_progress', priority: 'p1' } }, { node: { label: 'Second' } }] },
    language: 'en', base: '', open: () => undefined,
  } as unknown as Parameters<typeof TableSection>[0]['context'];
  try {
    await act(async () => { root.render(createElement(TableSection, { context })); });
    const rows = [...container.querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent));
    expect(rows).toEqual([['First', 'In progress', 'High'], ['Second', 'Not set', 'Not set']]);
  } finally { await act(async () => { root.unmount(); }); container.remove(); }
});

/**
 * A page turn (ALX-3114): the list holds 57 rows, six pages of ten, and the last one holds seven. The summary counts the
 * page whose rows the reader is looking at — never the offset of a page the server has not answered yet — and its upper
 * bound is the graph's own total, so a page that answers more rows than are left cannot read `51–60 / 57`.
 */
test('a page turn keeps the range of the page on screen until its rows arrive, and never runs past the total', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const reloads: Record<string, unknown>[] = [];
  const answer = (from: number, count: number, hasNext: boolean, cursor: string, total = 57) => ({
    edges: Array.from({ length: count }, (_, at) => ({ node: { id: `c${String(from + at)}`, kind: 'sample.column', label: `c${String(from + at)}` } })),
    totalCount: total,
    pageInfo: { hasNextPage: hasNext, endCursor: cursor },
  });
  const context = (data: unknown, busy = false) => ({
    section: {
      id: 'columns', component: 'table', on: 'root', replace: false, line: 1, alias: 's_columns',
      query: 'related(after: $columns_after) { edges { node { id } } }',
      params: { path: '.', pageSize: 10, columns: [{ label: { en: 'Column' }, path: 'node.label' }] },
    },
    data, language: 'en', base: '', busy, variables: {}, open: () => undefined,
    reload: (variables: Record<string, unknown>) => { reloads.push(variables); },
    renderSection: () => null, product: null, navigation: null, pageName: null,
  } as unknown as Parameters<typeof TableSection>[0]['context']);
  const range = () => container.querySelector('[data-testid="pagination-summary"]')?.textContent;
  const summary = () => container.textContent ?? '';
  const press = async (label: string): Promise<void> => {
    const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    expect(button).not.toBeNull();
    await act(async () => { button?.click(); });
  };
  try {
    await act(async () => { root.render(createElement(TableSection, { context: context({ ...answer(1, 10, true, 'c10') }) })); });
    expect(range()).toBe('1–10 / 57');
    // Five presses: the range follows each answered page, and the graph answers page by page.
    for (const [at, from] of [[1, 11], [2, 21], [3, 31], [4, 41]] as const) {
      await press('Next page');
      // The press alone changes nothing the reader counts: the rows of page `at + 1` are not here yet.
      expect([at, range()]).toEqual([at, at === 1 ? '1–10 / 57' : `${String((at - 1) * 10 + 1)}–${String(at * 10)} / 57`]);
      expect(reloads.at(-1)).toEqual({ columns_after: `c${String(at * 10)}` });
      await act(async () => { root.render(createElement(TableSection, { context: context({ ...answer(from, 10, true, `c${String(from + 9)}`) }) })); });
      expect(range()).toBe(`${String(from)}–${String(from + 9)} / 57`);
    }
    // The last page holds seven rows: the press shows no `51–60`, and the answer states the last of the 57.
    await press('Next page');
    expect(container.textContent).not.toContain('51–60');
    expect(range()).toBe('41–50 / 57');
    await act(async () => { root.render(createElement(TableSection, { context: context({ ...answer(51, 7, false, 'c57') }) })); });
    expect(range()).toBe('51–57 / 57');
    // An answer that carries more rows than the list holds still stops at the graph's own total.
    await act(async () => { root.render(createElement(TableSection, { context: context({ ...answer(51, 10, false, 'c57') }) })); });
    expect(range()).toBe('51–57 / 57');
    expect(summary()).not.toContain('56–65');
  } finally { await act(async () => { root.unmount(); }); container.remove(); }
});
