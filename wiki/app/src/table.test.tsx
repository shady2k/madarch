/** Graph-backed member links, anchors and typed table filters (madarch-64o5.135). */
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register({ url: 'http://localhost/e/sample.reader/owner' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { TableSection } = await import('./components/table.js');
const { formatValue } = await import('./components/format.js');
await import('./i18n.js');
afterAll(() => { GlobalRegistrator.unregister(); });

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
