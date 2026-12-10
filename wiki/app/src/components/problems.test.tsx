/**
 * The Problems page answers the question an agent opened (ALX-3472; the review's third finding): the row carries the
 * agent's words and an answer form, the form writes through the one authored path a person's edit takes — the question's
 * revision read first — and the listing is read again, so «Ждёт вас» falls by one the moment the answer stands.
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

/** What `/api/problems` answers before the answer stands, and after it: the row closes and the open count falls by one. */
const listingOf = (open: boolean) => ({
  problems: open ? [OPEN_PROBLEM] : [],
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
  let answered = false;
  (globalThis as { fetch: typeof fetch }).fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined;
    requests.push({ path: url.pathname + url.search, method, body });
    const json = (payload: unknown): Response => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.pathname.endsWith('/graphql')) return json({ data: { entity: { revision: 'rev-7' } } });
    if (url.pathname.endsWith('/api/problems')) return json(listingOf(!answered));
    if (url.pathname.endsWith('/api/authored') && method === 'PATCH') {
      answered = true;
      return json({ entity: { uid: 'q-1' } });
    }
    return json({});
  }) as typeof fetch;

  const page = await render();
  try {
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
    await act(async () => { save.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });

    // The write is the one authored path: the question's own revision, and the person's answer as the value.
    const write = requests.find((request) => request.path.includes('/api/authored') && request.method === 'PATCH');
    expect(write?.path).toContain('kind=question');
    expect(write?.path).toContain('uid=q-1');
    expect(write?.body).toEqual({ values: { answer: 'The domains are checkout, billing and identity.' } });
    // The listing is read again: the row is closed and «Ждёт вас» counts one fewer.
    expect(page.container.querySelector('[data-testid="problem-row"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="problems-total"]')?.textContent).toContain('0');
  } finally { await page.close(); }
}, 60_000);
