/**
 * The Problems page (ALX-4560 / ALX-3472):
 * - Reads one lightweight `GET /api/problems?view=summary` (no `problems[]` array).
 * - Collapsed categories issue 0 group-detail requests and mount 0 rows.
 * - Expanding a category fetches `GET /api/problems?rule=...&offset=0&limit=50` on demand; "Show more" fetches the next page.
 * - If `revision` changes between pages, the open group resets to `offset=0` and reloads summary (no mixed revisions).
 * - For `evidence-applicability`, shows `breakdown` and rule-specific labels in `ru`/`en` (never «Запах кода» / «Нужна правка вики»).
 * - The answer form writes through the authored path and refreshes summary + open group.
 */
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { EventSource?: unknown }).EventSource = undefined;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { PageView } = await import('../page.js');
const { TooltipProvider } = await import('./ui/tooltip.js');
const { setWikiLanguage } = await import('../i18n.js');

afterAll(() => { GlobalRegistrator.unregister(); });

type Section = Parameters<typeof PageView>[0]['composition']['sections'][number];
const section: Section = { id: 'problems', component: 'problem-actions', on: 'subject', replace: false, params: {}, line: 1, alias: 's_problems' } as Section;

const OPEN_PROBLEM = {
  id: 'wiki.open-question\u0000q-1', identity: 'q-1', section: 'wiki', rule: 'wiki.open-question', kind: 'open-question',
  sonar: 'code-smell', severity: 'major', closed: false,
  place: { label: 'I opened a question on the product entity', href: '/e/question/q-1', key: 'q-1' },
  entity: { label: 'madarch', href: '/e/product/e-1', key: 'product:madarch' },
  evidence: [], page: null, pageTitle: null, statement: null, sentence: 'I opened a question on the product entity', target: null,
  text: { code: 'agentQuestion' }, file: '', line: null, by: null, at: null,
  answer: { kind: 'question', uid: 'q-1' },
};

const summaryOf = (open: boolean, revision = open ? 'rev-1' : 'rev-2') => ({
  revision,
  categories: open ? [{ rule: 'wiki.open-question', kind: 'open-question', section: 'wiki', sonar: 'code-smell', severity: 'major', count: 1, open: 1, closed: 0, label: { en: 'Agent question without an answer', ru: 'Вопрос агента без ответа' } }] : [],
  sections: { code: 0, documents: 0, wiki: open ? 1 : 0 }, open: open ? 1 : 0, closed: open ? 0 : 1, dismissed: 0, notes: [],
});

const requests: { path: string; method: string; body: unknown }[] = [];

async function render(): Promise<{ container: HTMLElement; close: () => Promise<void> }> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(TooltipProvider, null, createElement(PageView, {
      composition: { template: 'problems', operation: '', variables: {}, sections: [section], findings: [] },
      data: {},
      runtime: {
        base: '', language: 'ru', busy: false, variables: {}, product: 'Portal',
        navigation: { product: 'Portal', groups: [], kinds: [], purposes: [] }, pageName: null,
        open: () => undefined, reload: () => undefined, role: 'everything',
        machine: { pluginIsolation: null, pluginsUnconfined: null, reload: () => undefined },
      },
    })));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  return { container, close: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
}

test('the answer form writes the person\'s words through the authored path, and «Ждёт вас» falls by one', async () => {
  await setWikiLanguage('ru');
  requests.length = 0;
  let answered = false;
  (globalThis as { fetch: typeof fetch }).fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined;
    requests.push({ path: url.pathname + url.search, method, body });
    const json = (payload: unknown): Response => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.pathname.endsWith('/graphql')) return json({ data: { entity: { revision: 'rev-7' } } });
    if (url.pathname.endsWith('/api/problems')) {
      const rule = url.searchParams.get('rule');
      if (rule !== null) {
        return json({
          revision: answered ? 'rev-2' : 'rev-1',
          rule,
          section: 'wiki',
          total: answered ? 0 : 1,
          offset: 0,
          limit: 50,
          hasMore: false,
          problems: answered ? [] : [OPEN_PROBLEM],
        });
      }
      return json(summaryOf(!answered));
    }
    if (url.pathname.endsWith('/api/entities/q-1') && method === 'PATCH') {
      answered = true;
      return json({ entity: { uid: 'q-1' } });
    }
    return json({});
  }) as typeof fetch;

  const page = await render();
  try {
    expect(page.container.querySelectorAll('[data-testid="problem-row"]')).toHaveLength(0);
    // Collapsed: only summary was fetched, 0 group detail requests.
    expect(requests.filter((r) => r.path.includes('rule='))).toHaveLength(0);
    const catSummary = page.container.querySelector('[data-testid="problem-category"] summary') as HTMLElement;
    expect(catSummary).not.toBeNull();
    await act(async () => { catSummary.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    const row = page.container.querySelector('[data-testid="problem-row"]');
    expect(row?.textContent).toContain('I opened a question on the product entity');
    expect(page.container.querySelector('[data-testid="problems-total"]')?.textContent).toContain('1');

    const text = page.container.querySelector('[data-testid="problem-answer-text"]') as unknown as HTMLTextAreaElement;
    expect(text).not.toBeNull();
    await act(async () => {
      text.value = 'The domains are checkout, billing and identity.';
      text.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    const save = page.container.querySelector('[data-testid="problem-answer-save"]') as HTMLElement;
    expect(save).not.toBeNull();
    await act(async () => { save.click(); await new Promise((resolve) => setTimeout(resolve, 30)); });

    const write = requests.find((request) => request.path.includes('/api/entities/q-1') && request.method === 'PATCH');
    expect(write?.body).toEqual({ kind: 'question', values: { answer: 'The domains are checkout, billing and identity.' } });
    expect(page.container.querySelector('[data-testid="problem-row"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="problems-total"]')?.textContent).toContain('0');
  } finally { await page.close(); }
}, 60_000);

test('collapsed categories fetch 0 details, expanded groups paginate lazily, show breakdown and rule-specific labels, and reset on revision change', async () => {
  await setWikiLanguage('ru');
  const { ProblemsSection } = await import('./problems.js');
  const makeRow = (i: number, rev: string, kind: 'unavailable' | 'stale') => ({
    id: `evidence-applicability\u0000${rev}-${kind}-${i}`,
    identity: `${rev}-${kind}-${i}`,
    section: 'wiki' as const,
    rule: 'evidence-applicability',
    kind: 'evidence-applicability',
    sonar: 'code-smell' as const,
    severity: kind === 'unavailable' ? 'major' as const : 'minor' as const,
    closed: false,
    place: { label: `src/${kind}-${i}.ts`, href: null, key: null },
    entity: { label: `src/${kind}-${i}.ts`, href: null, key: null },
    evidence: [{ label: `src/${kind}-${i}.ts`, href: null, key: null }],
    page: null, pageTitle: null, statement: null, sentence: null, target: null,
    text: kind === 'unavailable'
      ? { code: 'evidenceSupportMissing', args: { subject: `src/${kind}-${i}.ts`, evidence: `src/${kind}-${i}.ts` } }
      : { code: 'evidenceStale', args: { subject: `src/${kind}-${i}.ts`, evidence: `src/${kind}-${i}.ts`, count: 2 } },
    file: `src/${kind}-${i}.ts`, line: 1, by: null, at: null,
  });

  let revision = 'rev-1';
  const calls: string[] = [];
  const allRowsFor = (rev: string) => [
    ...Array.from({ length: 10 }, (_, i) => makeRow(i, rev, 'unavailable')),
    ...Array.from({ length: 110 }, (_, i) => makeRow(i, rev, 'stale')),
  ];

  (globalThis as { fetch: typeof fetch }).fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input), 'http://localhost');
    calls.push(url.pathname + url.search);
    const rule = url.searchParams.get('rule');
    if (rule !== null) {
      const offset = Number(url.searchParams.get('offset') ?? '0');
      const limit = Number(url.searchParams.get('limit') ?? '50');
      const kind = url.searchParams.get('kind');
      const rows = allRowsFor(revision).filter((r) => kind === null || (kind === 'stale' ? r.text.code === 'evidenceStale' : r.text.code !== 'evidenceStale'));
      const slice = rows.slice(offset, offset + limit);
      return new Response(JSON.stringify({
        revision,
        rule,
        section: 'wiki',
        total: rows.length,
        offset,
        limit,
        hasMore: offset + slice.length < rows.length,
        problems: slice,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      revision,
      categories: [{
        rule: 'evidence-applicability', kind: 'evidence-applicability', section: 'wiki',
        sonar: 'code-smell', severity: 'major', count: 120, open: 120, closed: 0,
        breakdown: { unavailable: 10, stale: 110 },
      }],
      sections: { code: 0, documents: 0, wiki: 120 },
      open: 120, closed: 0, dismissed: 0, notes: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;

  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(TooltipProvider, null, createElement(ProblemsSection, {
      context: { base: '/large', language: 'ru', busy: false, variables: {}, open: () => undefined, reload: () => undefined, section: { id: 'p', component: 'problem-actions', on: 'subject', replace: false, params: {}, line: 1, alias: 'p' }, data: undefined, renderSection: () => null, product: 'large' } as never,
    })));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
  try {
    // 1. Collapsed: 0 detail requests, 0 mounted rows, breakdown & rule-specific needs shown (no «Нужна правка вики»).
    expect(calls.filter((c) => c.includes('rule='))).toHaveLength(0);
    expect(container.querySelector('[data-testid="problem-category-count"]')?.textContent).toBe('120');
    expect(container.querySelector('[data-testid="problem-category-breakdown"]')?.textContent).toContain('10');
    expect(container.querySelector('[data-testid="problem-category-breakdown"]')?.textContent).toContain('110');
    expect(container.querySelector('[data-testid="problem-category-needs"]')?.textContent).toBe('Нужна перепроверка фактов');
    expect(container.querySelectorAll('[data-testid="problem-row"]')).toHaveLength(0);

    // 2. Expand: fetches page 1 (offset=0&limit=50), mounts 50 rows, never shows «Запах кода» or «Нужна правка вики».
    await act(async () => { (container.querySelector('[data-testid="problem-category"] summary') as HTMLElement).click(); await new Promise((resolve) => setTimeout(resolve, 25)); });
    expect(calls.some((c) => c.includes('rule=evidence-applicability') && c.includes('offset=0') && c.includes('limit=50'))).toBe(true);
    const rows = container.querySelectorAll('[data-testid="problem-row"]');
    expect(rows).toHaveLength(50);
    expect(rows[0]?.textContent).toContain('Утрата или спорная опора');
    expect(rows[0]?.textContent).not.toContain('Запах кода');
    expect(rows[0]?.textContent).not.toContain('Нужна правка вики');
    expect(container.querySelector('[data-testid="problem-category-shown"]')?.textContent).toContain('50 из 120');

    // 3. Click "Show more" while revision is unchanged: appends page 2 (100 rows).
    await act(async () => { (container.querySelector('[data-testid="problem-category-more"]') as HTMLElement).click(); await new Promise((resolve) => setTimeout(resolve, 25)); });
    expect(container.querySelectorAll('[data-testid="problem-row"]')).toHaveLength(100);

    // 4. Revision changes before clicking "Show more" again: resets to offset=0 of rev-2, never mixes rev-1 and rev-2 rows!
    revision = 'rev-2';
    await act(async () => { (container.querySelector('[data-testid="problem-category-more"]') as HTMLElement).click(); await new Promise((resolve) => setTimeout(resolve, 40)); });
    const afterReset = [...container.querySelectorAll('[data-testid="problem-row"]')];
    expect(afterReset).toHaveLength(50);
    expect(calls.some((c) => c.includes('view=summary'))).toBe(true);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
}, 60_000);
