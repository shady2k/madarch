/** Graph-backed member links, anchors and typed table filters (madarch-64o5.135). */
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register({ url: 'http://localhost/e/sample.reader/owner' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { TableSection } = await import('./components/table.js');
const { formatValue } = await import('./components/format.js');
const { i18n } = await import('./i18n.js');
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

test('milestone overview formats render detailFields, kind names, catalog readiness, evidence states, problems and stage links in EN and RU', async () => {
  const columns = [
    { label: { en: 'Item', ru: 'Задача' }, path: 'node.label' },
    { label: { en: 'Kind', ru: 'Вид' }, path: 'node.kind', format: 'kind' },
    { label: { en: 'Stage', ru: 'Этап' }, path: 'group.label', entityPath: 'group', unspecified: { en: 'Direct', ru: 'Прямая связь' } },
    { label: { en: 'Criterion', ru: 'Критерий' }, path: 'node.details', detailFields: ['done_criterion', 'acceptance_criterion'], unspecified: { en: 'No criterion', ru: 'Критерий не задан' } },
    { label: { en: 'Status', ru: 'Статус' }, path: 'node.details', detailField: 'status', format: 'badge', unspecified: { en: 'Status not set', ru: 'Статус не задан' }, values: { done: { en: 'Done', ru: 'Выполнена' }, accepted: { en: 'Accepted', ru: 'Принят' }, open: { en: 'Open', ru: 'Открыта' } } },
    { label: { en: 'Readiness', ru: 'Готовность' }, path: 'node.statusWorkflow', format: 'readiness' },
    { label: { en: 'Confirmations', ru: 'Подтверждения' }, path: 'node.details', format: 'evidence' },
    { label: { en: 'Problems', ru: 'Проблемы' }, path: 'node.entityProblems', format: 'problems' },
  ];
  const edges = [
    {
      group: { id: 'stage-1', kind: 'stage', label: 'Stage 1' },
      node: {
        id: 'task-1', kind: 'task', label: 'Verified task',
        statusWorkflow: { field: 'status', statuses: ['open', 'done'], satisfies: ['done'] },
        entityProblems: [],
        details: [
          { name: 'done_criterion', type: 'text', value: 'Unit tests green' },
          { name: 'status', type: 'value-set-value', value: 'done', contested: false, assertions: [{ id: 'a1', selected: true, value: 'done', evidence: [{ targetUid: 'snap-1', target: { id: 'snap-1', kind: 'sample.file', label: 'proof.ts' }, relation: 'supports', locator: {}, historicalValidity: 'VALID', currentApplicability: 'CURRENT', availability: 'AVAILABLE' }] }] },
        ],
      },
    },
    {
      group: null,
      node: {
        id: 'task-2', kind: 'task', label: 'Done without proof',
        statusWorkflow: { field: 'status', statuses: ['open', 'done'], satisfies: ['done'] },
        entityProblems: [{ id: 'prob-1', rule: 'missing-proof', fingerprint: 'f1', reason: 'Needs test log', locator: null, relation: 'system.problem-about' }],
        details: [
          { name: 'title', type: 'text', value: 'Done without proof', assertions: [{ id: 'atitle', selected: true, value: 'Done without proof', evidence: [{ targetUid: 'doc-1', target: { id: 'doc-1', kind: 'document', label: 'prd.md' }, relation: 'supports', locator: {}, historicalValidity: 'VALID', currentApplicability: 'CURRENT', availability: 'AVAILABLE' }] }] },
          { name: 'status', type: 'value-set-value', value: 'done', contested: false, assertions: [{ id: 'a2', selected: true, value: 'done', evidence: [] }] },
        ],
      },
    },
    {
      group: null,
      node: {
        id: 'task-3', kind: 'task', label: 'Stale proof',
        statusWorkflow: { field: 'status', statuses: ['open', 'done'], satisfies: ['done'] },
        entityProblems: [],
        details: [
          { name: 'status', type: 'value-set-value', value: 'done', contested: false, assertions: [{ id: 'a3', selected: true, value: 'done', evidence: [{ targetUid: 'snap-2', target: { id: 'snap-2', kind: 'sample.file', label: 'old.ts' }, relation: 'supports', locator: {}, historicalValidity: 'VALID', currentApplicability: 'STALE', availability: 'AVAILABLE' }] }] },
        ],
      },
    },
    {
      group: null,
      node: {
        id: 'stage-2', kind: 'stage', label: 'Unruled stage',
        statusWorkflow: null,
        entityProblems: [],
        details: [
          { name: 'acceptance_criterion', type: 'text', value: 'All features pass' },
          { name: 'status', type: 'value-set-value', value: 'done', contested: false, assertions: [] },
        ],
      },
    },
    {
      group: null,
      node: {
        id: 'custom-1', kind: 'custom.gate', label: 'Custom workflow item',
        statusWorkflow: { field: 'status', statuses: ['draft', 'accepted'], satisfies: ['accepted'] },
        entityProblems: [],
        details: [
          { name: 'status', type: 'value-set-value', value: 'accepted', contested: false, assertions: [{ id: 'a4', selected: true, value: 'accepted', evidence: [{ targetUid: 'snap-3', target: { id: 'snap-3', kind: 'sample.file', label: 'signed.txt' }, relation: 'supports', locator: {}, historicalValidity: 'VALID', currentApplicability: 'CURRENT', availability: 'AVAILABLE' }] }] },
        ],
      },
    },
  ];
  const makeContext = (language: 'en' | 'ru') => ({
    section: { id: 'workOverview', component: 'table', on: 'root', replace: false, line: 1, alias: 'workOverview', params: { path: '.', columns } },
    data: { edges, totalCount: edges.length, pageInfo: { hasNextPage: false, endCursor: null } },
    language, base: '', busy: false, variables: {}, open: () => undefined, reload: () => undefined,
    renderSection: () => null, product: null, pageName: null,
    navigation: {
      product: 'Test', groups: [], purposes: [],
      kinds: [
        { kind: 'task', one: language === 'ru' ? 'Задача' : 'Task', many: 'Tasks', definition: null, taken: true, authored: true, group: null, nav: null, count: 3, entryId: null, purpose: null, audience: null },
        { kind: 'stage', one: language === 'ru' ? 'Этап' : 'Stage', many: 'Stages', definition: null, taken: true, authored: true, group: null, nav: null, count: 1, entryId: null, purpose: null, audience: null },
      ],
    },
  }) as unknown as Parameters<typeof TableSection>[0]['context'];

  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { await i18n.changeLanguage('en'); root.render(createElement(TableSection, { context: makeContext('en') })); });
    const rowsEn = [...container.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));
    expect(rowsEn).toEqual([
      ['Verified task', 'Task', 'Stage 1', 'Unit tests green', 'Done', 'Ready (confirmed)', 'proof.ts', 'None'],
      ['Done without proof', 'Task', 'Direct', 'No criterion', 'Done', 'Unverified (no valid evidence)', 'No evidence', 'missing-proofNeeds test log'],
      ['Stale proof', 'Task', 'Direct', 'No criterion', 'Done', 'Unverified (no valid evidence)', 'old.ts Stale', 'None'],
      ['Unruled stage', 'Stage', 'Direct', 'All features pass', 'Done', 'No readiness rule in catalog', 'No evidence', 'None'],
      ['Custom workflow item', 'custom.gate', 'Direct', 'No criterion', 'Accepted', 'Ready (confirmed)', 'signed.txt', 'None'],
    ]);
    expect(container.querySelector('a[href="/e/stage/stage-1"]')?.textContent).toBe('Stage 1');
    expect(container.querySelector('a[href="/e/sample.file/snap-1"]')?.textContent).toBe('proof.ts');

    await act(async () => { await i18n.changeLanguage('ru'); root.render(createElement(TableSection, { context: makeContext('ru') })); });
    const rowsRu = [...container.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));
    expect(rowsRu[0]).toEqual(['Verified task', 'Задача', 'Stage 1', 'Unit tests green', 'Выполнена', 'Готова (подтверждена)', 'proof.ts', 'Нет']);
    expect(rowsRu[1]).toEqual(['Done without proof', 'Задача', 'Прямая связь', 'Критерий не задан', 'Выполнена', 'Не подтверждена (нет действующих подтверждений)', 'Подтверждений нет', 'missing-proofNeeds test log']);
    expect(rowsRu[3]).toEqual(['Unruled stage', 'Этап', 'Прямая связь', 'All features pass', 'Выполнена', 'В каталоге не задано правило готовности', 'Подтверждений нет', 'Нет']);
  } finally {
    await act(async () => { await i18n.changeLanguage('en'); root.unmount(); });
    container.remove();
  }
});


test('unknown evidence applicability stays unverified and shows Unknown badge; workflowField reads non-status field; truncated slice warns reader', async () => {
  const columns = [
    { label: { en: 'Item', ru: 'Задача' }, path: 'node.label' },
    { label: { en: 'Status', ru: 'Статус' }, path: 'node.details', detailField: 'status', format: 'badge', unspecified: { en: 'Status not set', ru: 'Статус не задан' }, values: { done: { en: 'Done', ru: 'Выполнена' }, shipped: { en: 'Shipped', ru: 'Поставлена' } } },
    { label: { en: 'Readiness', ru: 'Готовность' }, path: 'node.statusWorkflow', format: 'readiness' },
    { label: { en: 'Confirmations', ru: 'Подтверждения' }, path: 'node.details', format: 'evidence' },
    { label: { en: 'Problems', ru: 'Проблемы' }, path: 'node.entityProblems', format: 'problems', unspecified: { en: 'None', ru: 'Нет' } },
  ];
  const edges = [
    {
      node: {
        id: 'task-unknown', kind: 'task', label: 'Snapshot without source link',
        statusWorkflow: { field: 'status', statuses: ['open', 'done'], satisfies: ['done'] },
        entityProblems: [],
        details: [
          {
            name: 'status', type: 'value-set-value', value: 'done', contested: false,
            assertions: [{
              id: 'a-unk', selected: true, value: 'done',
              evidence: [{
                targetUid: 'snap-unk',
                target: { id: 'snap-unk', kind: 'system.content-snapshot', label: 'retained.txt' },
                relation: 'supports', locator: {},
                availability: 'AVAILABLE', historicalValidity: 'VALID', currentApplicability: 'UNKNOWN',
              }],
            }],
          },
        ],
      },
    },
    {
      node: {
        id: 'task-state', kind: 'custom.work', label: 'Custom state field task',
        statusWorkflow: { field: 'state', statuses: ['queued', 'shipped'], satisfies: ['shipped'] },
        entityProblems: [],
        details: [
          {
            name: 'state', type: 'value-set-value', value: 'shipped', contested: false,
            assertions: [{
              id: 'a-state', selected: true, value: 'shipped',
              evidence: [{
                targetUid: 'snap-ok',
                target: { id: 'snap-ok', kind: 'sample.file', label: 'ok.ts' },
                relation: 'supports', locator: {},
                availability: 'AVAILABLE', historicalValidity: 'VALID', currentApplicability: 'CURRENT',
              }],
            }],
          },
        ],
      },
    },
  ];
  const makeContext = (language: 'en' | 'ru', truncated: boolean, hasNextPage: boolean) => ({
    section: {
      id: 'workOverview', component: 'table', on: 'root', replace: false, line: 1, alias: 'workOverview',
      query: 'relatedHierarchy(id: $id, first: $workOverview_first, after: $workOverview_after) { edges { node { id } } }',
      params: { path: '.', pageSize: 2, columns },
    },
    data: { edges, totalCount: 3, truncated, pageInfo: { hasNextPage, endCursor: 'c2' } },
    language, base: '', busy: false, variables: {}, open: () => undefined, reload: () => undefined,
    renderSection: () => null, product: null, pageName: null, navigation: null,
  }) as unknown as Parameters<typeof TableSection>[0]['context'];

  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { await i18n.changeLanguage('en'); root.render(createElement(TableSection, { context: makeContext('en', true, false) })); });
    const rowsEn = [...container.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));
    expect(rowsEn).toEqual([
      ['Snapshot without source link', 'Done', 'Unverified (no valid evidence)', 'retained.txt Unknown', 'None'],
      ['Custom state field task', 'Shipped', 'Ready (confirmed)', 'ok.ts', 'None'],
    ]);
    expect(container.querySelector('[data-testid="pagination-summary"]')?.textContent).toBe('1–2 / 3+');
    expect(container.querySelector('[data-testid="table-truncated"]')?.textContent).toContain('Traversal limit reached');

    await act(async () => { await i18n.changeLanguage('ru'); root.render(createElement(TableSection, { context: makeContext('ru', true, false) })); });
    const rowsRu = [...container.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));
    expect(rowsRu).toEqual([
      ['Snapshot without source link', 'Выполнена', 'Не подтверждена (нет действующих подтверждений)', 'retained.txt Неизвестно', 'Нет'],
      ['Custom state field task', 'Поставлена', 'Готова (подтверждена)', 'ok.ts', 'Нет'],
    ]);
    expect(container.querySelector('[data-testid="table-truncated"]')?.textContent).toContain('Достигнут предел обхода');
  } finally {
    await act(async () => { await i18n.changeLanguage('en'); root.unmount(); });
    container.remove();
  }
});
