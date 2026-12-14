/**
 * Unified records-list page contract (ALX-4138, ALX-4139):
 * - plural kind title (`many`) in H1, breadcrumb, and `pageTitleOf` while keeping explicit template overrides;
 * - ordered actions in `PageActionsMount` (mode switch -> fill -> create) and `<Dialog>` create form;
 * - compact search toolbar (no `Find` button, Esc clear, right-aligned count, empty states);
 * - generic auto-columns derived from `node.details` without per-kind page templates;
 * - localized field labels in `DetailsSection`.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { composePage, type Bootstrap, type ComposedSection, type PageComposition } from '../../../src/page-contract/index.js';
import type { PageRuntime } from './page.js';

GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nextProvider } = await import('react-i18next');
const { i18n } = await import('./i18n.js');
const { PageView } = await import('./page.js');
const { pageTitleOf } = await import('./components/header.js');

afterAll(() => { GlobalRegistrator.unregister(); });

const ROOT = join(import.meta.dir, '../../..');
const entityTemplate = readFileSync(join(ROOT, 'catalog/templates/pages/entity.yaml'), 'utf8');
const catalogueEntityTemplate = readFileSync(join(ROOT, 'catalog/templates/pages/catalogue-entity.yaml'), 'utf8');
const catalogueCodeTableTemplate = readFileSync(join(ROOT, 'catalog/templates/pages/catalogue-code-table.yaml'), 'utf8');

const bootstrap: Bootstrap = {
  structureRevision: 'rev-1',
  language: 'en',
  home: null,
  catalogueTemplate: 'catalogue-entity',
  templates: [
    { name: 'entity', body: entityTemplate },
    { name: 'catalogue-entity', body: catalogueEntityTemplate },
    { name: 'catalogue-code-table', body: catalogueCodeTableTemplate },
  ],
  recordTemplates: [],
  ownTemplates: [{ id: 'table-kind-id', template: 'catalogue-code-table' }],
  roles: ['developer'],
  roleLeads: [],
};

async function mountPage(
  composition: PageComposition,
  data: Record<string, unknown>,
  opts: {
    language?: string;
    authored?: boolean;
    kind?: string;
    onOpen?: (address: string) => void;
    onReload?: (vars: Record<string, unknown>) => void;
  } = {},
) {
  const language = opts.language ?? 'en';
  await i18n.changeLanguage(language);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const runtime: PageRuntime = {
    base: '',
    language,
    busy: false,
    variables: {},
    open: (addr) => { opts.onOpen?.(addr); },
    reload: (vars) => { opts.onReload?.(vars); },
    product: 'demo',
    navigation: {
      product: 'demo',
      groups: [],
      purposes: [],
      kinds: [
        {
          kind: opts.kind ?? 'demo.scenario',
          one: language === 'ru' ? 'Сценарий' : 'Use case',
          many: language === 'ru' ? 'Сценарии' : 'Use cases',
          definition: null,
          taken: true,
          authored: opts.authored ?? true,
          group: null,
          nav: null,
          count: 2,
          entryId: 'uc-kind-id',
          purpose: null,
          audience: null,
        },
      ],
    },
    pageName: null,
    role: 'developer',
  };
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <PageView composition={composition} data={data} runtime={runtime} />
      </I18nextProvider>,
    );
  });
  return {
    container,
    close: async () => {
      await act(async () => { root.unmount(); });
      container.remove();
    },
  };
}

describe('unified records-list composition and rendering', () => {
  test('composePage uses plural `many`, suppresses `records` title, and keeps explicit header overrides', () => {
    const recordsPage = composePage(bootstrap, { kind: 'catalogue', id: 'uc-kind-id', view: 'records', lang: 'en' });
    expect(recordsPage.findings).toEqual([]);
    expect(recordsPage.catalogueView).toEqual({ id: 'uc-kind-id', view: 'records' });
    const header = recordsPage.sections.find((s) => s.component === 'header')!;
    expect(header.params['titlePath']).toBe('many');
    expect(header.params['fallbackTitlePath']).toBe('label');
    const records = recordsPage.sections.find((s) => s.id === 'records')!;
    expect(records.title).toBeUndefined();
    expect(records.params['compactToolbar']).toBe(true);
    // createAuthored is before records, never trailing below the table.
    const ids = recordsPage.sections.map((s) => s.id);
    expect(ids.indexOf('createAuthored')).toBeLessThan(ids.indexOf('records'));

    // Explicit header override (`titlePath: missing`) keeps priority.
    const tableKindPage = composePage(bootstrap, { kind: 'catalogue', id: 'table-kind-id', view: 'records', lang: 'en' });
    const tableHeader = tableKindPage.sections.find((s) => s.component === 'header')!;
    expect(tableHeader.params['titlePath']).toBe('missing');
  });

  test('renders unified header actions in order, auto-columns for code-keyed kind, and opens create dialog', async () => {
    const composition = composePage(bootstrap, { kind: 'catalogue', id: 'uc-kind-id', view: 'records', lang: 'ru' });
    const opened: string[] = [];
    const data = {
      header: { kind: 'catalogue', label: 'Сценарий', many: 'Сценарии' },
      fillKind: { name: 'demo.scenario' },
      createAuthored: {
        name: 'demo.scenario',
        fields: [
          { name: 'identifier', label: 'Идентификатор', type: 'text', nullable: false },
          { name: 'name', label: 'Название', type: 'text', nullable: false },
          { name: 'goal', label: 'Цель', type: 'text', nullable: true },
        ],
      },
      records: {
        instances: {
          totalCount: 2,
          pageInfo: { hasNextPage: false, endCursor: null },
          edges: [
            {
              node: {
                id: 'u1',
                kind: 'demo.scenario',
                label: 'Запись сценария через общий API',
                details: [
                  { name: 'identifier', label: 'Идентификатор', type: 'text', key: true, value: 'UC-001' },
                  { name: 'name', label: 'Название', type: 'text', key: false, value: 'Запись сценария через общий API' },
                  { name: 'goal', label: 'Цель', type: 'text', key: false, value: 'Сохранить сценарий с авторством' },
                ],
              },
            },
            {
              node: {
                id: 'u2',
                kind: 'demo.scenario',
                label: 'Сопряжение внешнего агента',
                details: [
                  { name: 'identifier', label: 'Идентификатор', type: 'text', key: true, value: 'UC-002' },
                  { name: 'name', label: 'Название', type: 'text', key: false, value: 'Сопряжение внешнего агента' },
                  { name: 'goal', label: 'Цель', type: 'text', key: false, value: 'Выдать ограниченный токен' },
                ],
              },
            },
          ],
        },
      },
    };
    expect(pageTitleOf(composition, data, 'ru')).toBe('Сценарии');
    const page = await mountPage(composition, data, { language: 'ru', authored: true, onOpen: (a) => opened.push(a) });
    try {
      expect(page.container.querySelector('[data-testid="page-title"]')?.textContent).toBe('Сценарии');
      expect(page.container.querySelector('h2')).toBeNull();

      // Ordered actions inside PageActionsMount: switch -> fill -> create.
      const actionBar = page.container.querySelector('[data-testid="page-action"]');
      expect(actionBar).not.toBeNull();
      const slots = [...actionBar!.querySelectorAll('[data-action-slot]')].map((el) => el.getAttribute('data-action-slot'));
      expect(slots).toEqual(['kind-view', 'fill-kind', 'create-authored']);

      // Compact toolbar: search + count, no Find button.
      expect(page.container.querySelector('[data-testid="table-search"]')).not.toBeNull();
      expect(page.container.querySelector('[data-testid="table-find"]')).toBeNull();
      expect(page.container.querySelector('[data-testid="table-count"]')?.textContent).toBe('2 записи');

      // Auto-derived columns: Identifier (mono code link) + Name (primary link) + Goal (clamped).
      const headers = [...page.container.querySelectorAll('thead th')].map((th) => th.textContent?.trim());
      expect(headers).toEqual(['Идентификатор', 'Название', 'Цель']);
      expect(page.container.textContent).toContain('UC-001');
      expect(page.container.textContent).toContain('Запись сценария через общий API');
      expect(page.container.textContent).toContain('Сохранить сценарий с авторством');

      // Clicking "+ Создать" opens Dialog with localized Russian field labels.
      const createBtn = page.container.querySelector<HTMLButtonElement>('[data-testid="create-authored"]');
      await act(async () => { createBtn?.click(); });
      const dialog = document.body.querySelector('[data-testid="authored-create-dialog"]');
      expect(dialog).not.toBeNull();
      const formLabels = [...dialog!.querySelectorAll('label')].map((l) => l.textContent?.replace(' *', '').trim());
      expect(formLabels).toEqual(['Идентификатор', 'Название', 'Цель']);
    } finally {
      await page.close();
    }
  });

  test('auto-columns omit redundant code column when key equals label (milestone) and bound narrow tables', async () => {
    const composition = composePage(bootstrap, { kind: 'catalogue', id: 'uc-kind-id', view: 'records', lang: 'en' });
    const milestoneData = {
      header: { kind: 'catalogue', label: 'Milestone', many: 'Milestones' },
      fillKind: { name: 'milestone' },
      createAuthored: { name: 'milestone', fields: [] },
      records: {
        instances: {
          totalCount: 1,
          pageInfo: { hasNextPage: false, endCursor: null },
          edges: [
            {
              node: {
                id: 'm1',
                kind: 'milestone',
                label: 'v1.0 Release',
                details: [
                  { name: 'name', label: 'Name', type: 'text', key: true, value: 'v1.0 Release' },
                  { name: 'status', label: 'Status', type: 'value-set-value', key: false, value: 'in_progress' },
                  { name: 'target_date', label: 'Target date', type: 'timestamp', key: false, value: '2026-12-20T00:00:00Z' },
                ],
              },
            },
          ],
        },
      },
    };
    const page = await mountPage(composition, milestoneData, { language: 'en', authored: false, kind: 'milestone' });
    try {
      const headers = [...page.container.querySelectorAll('thead th')].map((th) => th.textContent?.trim());
      expect(headers).toEqual(['Label', 'Status', 'Target date']);
      expect(page.container.textContent).toContain('In progress');
    } finally {
      await page.close();
    }

    // Generic 1-column kind gets max-w-[var(--measure)].
    const narrowData = {
      header: { kind: 'catalogue', label: 'Tag', many: 'Tags' },
      fillKind: { name: 'tag' },
      createAuthored: { name: 'tag', fields: [] },
      records: {
        instances: {
          totalCount: 1,
          pageInfo: { hasNextPage: false, endCursor: null },
          edges: [{ node: { id: 't1', kind: 'tag', label: 'alpha', details: [{ name: 'name', label: 'Name', type: 'text', key: true, value: 'alpha' }] } }],
        },
      },
    };
    const narrowPage = await mountPage(composition, narrowData, { language: 'en', authored: false, kind: 'tag' });
    try {
      const wrap = narrowPage.container.querySelector('.ui-table-wrap');
      expect(wrap?.className).toContain('max-w-[var(--measure)]');
    } finally {
      await narrowPage.close();
    }
  });

  test('DetailsSection prefers localized field label over raw field name', async () => {
    const detailsSection: ComposedSection = {
      id: 'details',
      alias: 's_details',
      component: 'details',
      on: 'subject',
      replace: false,
      params: { path: 'details' },
      line: 1,
    };
    const comp: PageComposition = { template: 'entity', operation: '', variables: {}, sections: [detailsSection], findings: [] };
    const page = await mountPage(comp, {
      details: {
        details: [
          { name: 'goal', label: 'Цель', type: 'text', key: false, value: 'Доставить сценарий', contested: false, assertions: [] },
          { name: 'custom_field', label: null, type: 'text', key: false, value: 'Значение', contested: false, assertions: [] },
        ],
      },
    }, { language: 'ru' });
    try {
      const terms = [...page.container.querySelectorAll('dt')].map((dt) => dt.textContent?.trim());
      expect(terms).toEqual(['Цель', 'Custom field']);
    } finally {
      await page.close();
    }
  });
});
