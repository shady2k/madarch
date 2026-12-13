/**
 * The logs page and the kit's log viewer (madarch-64o5.88): the graph answers one page of every log, the page filters
 * and follows it,
 * a row opens its full text and context, and the viewer's list is virtualised and shows its empty and loading states in
 * the reader's language.
 */
import { afterAll, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/p/logs' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { LogsSection } = await import('./logs.js');
import type { SectionContext } from './types.js';
const { KitPage } = await import('../kit-page.js');
const { TooltipProvider } = await import('./ui/tooltip.js');
const { LogViewer } = await import('./ui/log-viewer.js');
const { setWikiLanguage, i18n } = await import('../i18n.js');
afterAll(() => { GlobalRegistrator.unregister(); });

/** One page of the route's answer: a server record, a plugin's error line, an agent's step and a run's span. */
const ANSWER = {
  entries: [
    { id: 'fill-a:fill-a.log.jsonl:0', at: Date.parse('2026-11-15T09:41:01.000Z'), level: 'info', source: 'fill', run: 'fill-a', unit: 'disk:code.file', message: 'fill started', code: 'fill-started', arguments: {}, quoted: false, file: null, line: null, path: null, detail: null, cut: false, fields: {} },
    { id: 'fill-a:fill-a.log.jsonl:2', at: Date.parse('2026-11-15T09:41:03.000Z'), level: 'error', source: 'fill', run: 'fill-a', unit: null, message: 'the plugin session failed: the plugin is pinned to an interpreter this machine does not run', code: 'plugin-session-failed', arguments: { detail: 'the plugin is pinned to an interpreter this machine does not run' }, quoted: false, file: 'host.ts', line: 1, path: '/work/product/plugins/disk/plugin.json', detail: 'Error: the plugin is pinned\n    at startPluginProcess (src/plugin/sandbox.ts:210:11)', cut: false, fields: { code: 'plugin-closure' } },
    { id: 'fill-a:disk:0', at: Date.parse('2026-11-15T09:41:03.500Z'), level: 'info', source: 'plugin', run: 'fill-a', unit: 'disk:code.file', message: 'reading src/index.ts', code: null, arguments: {}, quoted: true, file: null, line: null, path: null, detail: null, cut: false, fields: {} },
    { id: 'fill-a:agent-fill:doc.term:given', at: Date.parse('2026-11-15T09:41:04.000Z'), level: 'info', source: 'agent', run: 'fill-a', unit: 'agent-fill:doc.term', message: 'the agent fixture was given the unit agent-fill:doc.term', code: 'agent-given', arguments: { agent: 'fixture', unit: 'agent-fill:doc.term' }, quoted: false, file: null, line: null, path: null, detail: 'Fill the term.', cut: false, fields: {} },
    { id: 'fill-a:fill-a.jsonl:0', at: Date.parse('2026-11-15T09:41:05.000Z'), level: 'info', source: 'trace', run: 'fill-a', unit: null, message: 'plugin.unit 500 ms', code: null, arguments: {}, quoted: false, file: null, line: null, path: null, detail: null, cut: false, fields: { 'madarch.plugin.unit': 'disk:code.file' } },
  ],
  more: false,
  scanned: 5,
  truncated: false,
  runs: ['fill-a', 'fill-b'],
  sources: ['engine', 'fill', 'plugin', 'agent', 'store', 'trace'],
  levels: ['debug', 'info', 'warn', 'error'],
};

const requests: string[] = [];
/** The variables each `/graphql` operation carried. */
const variables: Record<string, unknown>[] = [];

/** The minimal context the Logs section reads: the page's template binds its `run` variable and the frame its address. */
function context(): SectionContext {
  return {
    section: { id: 'logs', alias: 'logs', component: 'logs', on: 'root', params: {}, replace: false, line: 1 },
    data: null, language: (i18n.resolvedLanguage ?? 'en').startsWith('ru') ? 'ru' : 'en', base: '', busy: false, variables: {},
    reload: () => undefined, open: () => undefined,
    renderSection: () => null, product: 'Sample', navigation: { product: 'Sample', groups: [], purposes: [], kinds: [] }, pageName: 'logs',
  };
}

/** Renders the Logs page with the route's answer; `empty` answers a page with no entry. */
async function render(options: { empty?: boolean; answer?: unknown } = {}): Promise<{ container: HTMLElement; close: () => Promise<void> }> {
  requests.length = 0;
  variables.length = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    requests.push(url.pathname + url.search);
    const asked = typeof init?.body === 'string' ? JSON.parse(init.body) as { variables?: Record<string, unknown> } : {};
    if (url.pathname === '/graphql') variables.push(asked.variables ?? {});
    const body = options.answer ?? (options.empty === true ? { ...ANSWER, entries: [], scanned: 0 } : ANSWER);
    // The logs page reads through the graph: the one read API answers the operation's `logs` field.
    const payload = url.pathname === '/graphql' ? { data: { logs: body } } : body;
    return new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(LogsSection, { context: context() })); });
  await settle(10);
  return { container, close: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
}

async function settle(times = 10): Promise<void> {
  for (let at = 0; at < times; at += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
}

/**
 * One choice of a kit menu: the trigger opens it, and the item is chosen. The menu's items carry the control's test id
 * and the value behind it, so a test names the choice it makes without reading a label.
 */
async function choose(page: { container: HTMLElement }, menu: string, value: string): Promise<void> {
  const trigger = page.container.querySelector(`[data-testid="${menu}"]`) as HTMLElement | null;
  expect(trigger).not.toBeNull();
  // Radix opens its menu on the pointer's press, not on a plain click: the press is dispatched as a browser makes it.
  await act(async () => {
    trigger!.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    trigger!.click();
  });
  await settle(6);
  const item = document.querySelector(`[data-testid="${menu}-${value}"]`) as HTMLElement | null;
  expect(item).not.toBeNull();
  await act(async () => { item!.click(); });
  await settle(6);
}

/** A native value set, so React's value tracker sees the typed text. */
function type(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value') ?? Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

test('the logs page reads every source, filters through the route and opens a row with its text and context', async () => {
  await setWikiLanguage('ru');
  const page = await render();
  try {
    expect(requests[0]).toBe('/graphql');
    const rows = page.container.querySelectorAll('[data-testid="log-row"]');
    expect(rows).toHaveLength(5);
    expect(page.container.textContent).toContain('Показано 5 записей из 5 прочитанных');
    // The engine's own events are worded from the locales on a Russian page; outside text stays as written and is drawn
    // as a quotation, so a reader knows whose words they are.
    const messages = [...page.container.querySelectorAll('[data-testid="log-message"]')].map((row) => row.textContent ?? '');
    expect(messages).toContain('Заполнение начато.');
    expect(messages).toContain('Сбой сессии плагина: the plugin is pinned to an interpreter this machine does not run');
    const quoted = page.container.querySelectorAll('[data-testid="log-message"][data-quoted="true"]');
    expect([...quoted].map((row) => row.textContent)).toEqual(['reading src/index.ts']);
    expect(messages).not.toContain('fill started');
    // The error row carries its level marker, and opening it shows the whole text, the stack and the context.
    const error = [...rows].find((row) => row.getAttribute('data-level') === 'error');
    expect(error?.querySelector('[data-testid="log-level"]')?.getAttribute('data-level')).toBe('error');
    await act(async () => { (error as HTMLElement).click(); });
    await settle(2);
    const detail = page.container.querySelector('[data-testid="log-detail"]');
    expect(detail?.textContent).toContain('the plugin is pinned to an interpreter this machine does not run');
    // A worded row keeps the record's own words in its detail.
    expect(detail?.querySelector('[data-testid="log-detail-raw-message"]')?.textContent).toContain('the plugin session failed:');
    expect(detail?.querySelector('[data-testid="log-detail-raw"]')?.textContent).toContain('at startPluginProcess');
    expect(detail?.textContent).toContain('host.ts:1');
    expect(detail?.textContent).toContain('/work/product/plugins/disk/plugin.json');
    expect(detail?.textContent).toContain('plugin-closure');
    // A filter is the route's, and the control is the kit's menu: the page asks again with what was chosen.
    expect(page.container.querySelector('select')).toBeNull();
    await choose(page, 'log-level-filter', 'error');
    expect(variables.some((asked) => asked['level'] === 'error')).toBe(true);
    await choose(page, 'log-source', 'fill');
    expect(variables.some((asked) => Array.isArray(asked['sources']) && (asked['sources'] as string[]).includes('fill'))).toBe(true);
    // A run filters the page and links to the run's own page.
    await choose(page, 'log-run', 'fill-a');
    expect(variables.some((asked) => asked['run'] === 'fill-a')).toBe(true);
    expect(page.container.querySelector('[data-testid="logs-run-link"] a')?.getAttribute('href')).toBe('/p/run?run=fill-a');
  } finally {
    await page.close();
  }
});

/**
 * The trace is a source of its own (ALX-3959): the run's card links it by name, so the address binds the page's source,
 * and the source menu's empty choice says what it leaves out rather than promising the trace under «Все».
 */
test('the address names the trace as the source, and the source menu says what «Все» leaves out', async () => {
  await setWikiLanguage('ru');
  window.history.replaceState({}, '', '/p/logs?run=fill-a&source=trace');
  const page = await render();
  try {
    // The page's first read carries the source the address asked for, beside the run.
    expect(variables[0]?.['sources']).toEqual(['trace']);
    expect(variables[0]?.['run']).toBe('fill-a');
    // The choice that keeps every source but the trace says so.
    const trigger = page.container.querySelector('[data-testid="log-source"]') as HTMLElement | null;
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger!.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
      trigger!.click();
    });
    await settle(6);
    expect(document.querySelector('[data-testid="log-source-"]')?.textContent).toBe('Все, кроме трассы');
  } finally {
    await page.close();
    window.history.replaceState({}, '', '/p/logs');
  }
});

test('the search is highlighted, the follow control pauses the tail, and an empty answer says so', async () => {
  await setWikiLanguage('ru');
  const page = await render();
  try {
    const search = page.container.querySelector('input[type="search"]') as HTMLInputElement;
    await act(async () => { type(search, 'pinned'); });
    // The text filter waits for the typing to stop, and the read follows it.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    await settle(20);
    expect(variables.some((asked) => asked['q'] === 'pinned')).toBe(true);
    // The row's own words carry the match as a mark, so a reader sees what the search found.
    const marks = page.container.querySelectorAll('[data-testid="log-row"] mark');
    expect(marks.length).toBeGreaterThan(0);
    // Following reads again each second; pausing stops it, and the control says which state it is in.
    const follow = page.container.querySelector('[data-testid="log-follow"]') as HTMLButtonElement;
    expect(follow.textContent).toContain('Пауза');
    const before = requests.length;
    await act(async () => { follow.click(); });
    await settle(2);
    expect(page.container.querySelector('[data-testid="log-follow"]')?.textContent).toContain('Следить');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_200)); });
    expect(requests.length).toBe(before);
  } finally {
    await page.close();
  }
  const empty = await render({ empty: true });
  try {
    expect(empty.container.querySelector('[data-testid="log-empty"]')?.textContent).toBe('Ни одна запись не подходит под фильтры.');
  } finally {
    await empty.close();
  }
});

test('the kit page draws the log viewer in its states, and the list is virtualised', async () => {
  await setWikiLanguage('ru');
  globalThis.fetch = (async () => new Response('{}', { headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(TooltipProvider, null, createElement(KitPage))); });
  await settle(4);
  try {
    expect(container.querySelectorAll('[data-testid="log-viewer"]').length).toBeGreaterThanOrEqual(4);
    expect(container.querySelector('[data-testid="log-empty"]')?.textContent).toContain('Ни одна запись');
    expect(container.querySelector('[data-testid="log-loading"]')).not.toBeNull();
    // The error state is drawn open: its detail carries the stack and the context.
    expect(container.querySelector('[data-testid="log-detail-raw"]')?.textContent).toContain('at startPluginProcess');
    // The kit's own filter controls stand beside the viewer, in their states: the menu (closed and open) and the moment
    // field (with a moment, empty, and its panel open).
    expect(container.querySelector('[data-testid="kit-choice-menu"]')).not.toBeNull();
    // Its open state is a picture inside its own sample: nothing of the kit's own floats over the page at rest.
    expect(container.querySelector('[data-testid="kit-choice-open"]')?.textContent).toContain('Источник');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.querySelector('[data-radix-popper-content-wrapper]')).toBeNull();
    expect(container.querySelector('[data-testid="kit-moment"]')?.textContent).toMatch(/2026/u);
    expect(container.querySelector('[data-testid="kit-moment-empty"]')?.textContent).toBe('Любое время');
    expect(container.querySelector('[data-testid="date-time-panel"]')).not.toBeNull();
    // Every word of the kit's samples is the reader's: the labels name the control, and the count is a sentence.
    expect(container.textContent).not.toContain('5 of 5');
    expect(container.textContent).not.toContain('1 of 5');
    expect(container.querySelectorAll('[data-testid="log-viewer"]')[0]?.textContent).toContain('Показано 5 записей из 5 прочитанных');
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

test('the list is virtualised: thousands of entries draw only the rows in view', async () => {
  await setWikiLanguage('ru');
  const entries = Array.from({ length: 5_000 }, (_, at) => ({
    id: `entry-${String(at)}`, at: new Date(Date.parse('2026-11-15T09:00:00.000Z') + at).toISOString(), level: 'info' as const,
    source: 'Сервер', run: null, unit: null, message: `record ${String(at)}`, detail: null, fields: {},
  }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const filters = { source: '', level: '', run: '', from: '', to: '', query: '' };
  const labels = {
    source: 'Источник', level: 'Уровень', run: 'Запуск', from: 'С', to: 'По', search: 'Поиск', all: 'Все', older: 'Старые',
    empty: 'Пусто', loading: 'Читаю', follow: 'Следить', pause: 'Пауза', copy: 'Копировать', copied: 'Скопировано',
    context: 'Контекст', details: 'Записи', quoted: 'цитата', levels: { debug: 'Отладка', info: 'Информация', warn: 'Предупреждение', error: 'Ошибка' },
    dateTime: { none: 'Любое время', title: 'Выберите момент', clear: 'Сбросить', done: 'Готово', hour: 'Часы', minute: 'Минуты', second: 'Секунды', previous: 'Предыдущий месяц', next: 'Следующий месяц', close: 'Закрыть' },
  };
  await act(async () => { root.render(createElement(LogViewer, { entries, filters, onFilters: () => undefined, sources: [], runs: [], labels, live: false, onLive: () => undefined, locale: 'ru' })); });
  await settle(2);
  try {
    const drawn = container.querySelectorAll('[data-testid="log-row"]');
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.length).toBeLessThan(60);
    expect(container.querySelector('[data-testid="log-rows"]')).not.toBeNull();
    // The list holds all five thousand rows as its own height, and draws the ten-odd rows the viewport shows.
    const window = container.querySelector('[data-testid="log-window"]')?.parentElement as HTMLElement | null;
    expect(window?.style.height).toBe(`${String(5_000 * 26)}px`);
    expect([...container.querySelectorAll('[data-testid="log-row"]')].some((row) => (row.textContent ?? '').includes('record 0'))).toBe(true);
    expect([...container.querySelectorAll('[data-testid="log-row"]')].some((row) => (row.textContent ?? '').includes('record 4999'))).toBe(false);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

test('a row draws one time in the reader’s clock, and the moment filter is the kit’s field', async () => {
  await setWikiLanguage('ru');
  setSystemTime(ANSWER.entries[0]!.at);
  let close: (() => Promise<void>) | undefined;
  try {
    const page = await render();
    close = page.close;
    const row = page.container.querySelector('[data-testid="log-row"]') as HTMLElement;
    const times = row.querySelectorAll('[data-testid="log-time"]');
    expect(times).toHaveLength(1);
    // 24 hours and the locale's own millisecond mark: no «AM», no «PM», no second time anywhere in the row.
    expect(times[0]?.textContent).toMatch(/^\d{2}:\d{2}:\d{2},\d{3}$/u);
    expect(row.textContent).not.toMatch(/AM|PM/u);
    // The filters are the kit's: a button that names its choice, and the moment field's own words.
    expect(page.container.querySelector('select')).toBeNull();
    expect(page.container.querySelector('[data-testid="log-from"]')?.textContent).toBe('Любое время');
    await act(async () => { (page.container.querySelector('[data-testid="log-from"]') as HTMLElement).click(); });
    await settle(6);
    const panel = document.querySelector('[data-testid="date-time-panel"]');
    expect(panel).not.toBeNull();
    // The month and the control words are Russian, in the reader's own language.
    expect(panel?.textContent).toMatch(/[а-яё]/iu);
    expect(panel?.querySelector('[data-testid="date-time-month"]')?.textContent).toContain('ноябрь');
    const days = [...panel!.querySelectorAll('[role="grid"] button')];
    expect(days.length).toBeGreaterThan(27);
    await act(async () => { (days[14] as HTMLElement).click(); });
    const hour = panel!.querySelector('[data-testid="date-time-hour"]') as HTMLInputElement;
    await act(async () => { type(hour, '11'); });
    await act(async () => { (panel!.querySelector('[data-testid="date-time-done"]') as HTMLElement).click(); });
    await settle(20);
    expect(variables.some((asked) => typeof asked['from'] === 'number')).toBe(true);
    // The trigger then shows the chosen moment in the reader's words, not a placeholder of the browser's.
    const shown = page.container.querySelector('[data-testid="log-from"]')?.textContent ?? '';
    expect(shown).not.toBe('Любое время');
    expect(shown).toMatch(/2026/u);
  } finally {
    setSystemTime();
    await close?.();
  }
});

/**
 * One row of the journal states the evidence its record carries (ALX-3148, item 8): the plugin and the unit it belongs to,
 * how long it took and what it wrote, beside a sentence a person can read — so two hundred identical phrases stop being
 * two hundred rows of nothing. A row with no such record keeps its plain sentence.
 */
test('a journal row states the plugin, the unit, its duration and its counters', async () => {
  await setWikiLanguage('ru');
  const page = await render({
    answer: {
      ...ANSWER,
      entries: [
        // A unit the disk plugin extracted: the record's own fields name the unit, the time it took and what it wrote.
        { id: 'fill-a:fill-a.log.jsonl:0', at: Date.parse('2026-11-15T09:41:03.000Z'), level: 'info', source: 'fill', run: 'fill-a', unit: 'disk:code.file', message: 'unit extracted', code: 'unit-extracted', arguments: {}, quoted: false, file: null, line: null, path: null, detail: null, cut: false, fields: { unitId: 'disk:code.file', bytes: '1048576', ms: '120', vertices: '3', edges: '2' } },
        // A plugin that introduced itself: the record names the plugin and what its contract declares.
        { id: 'fill-a:fill-a.log.jsonl:1', at: Date.parse('2026-11-15T09:41:02.000Z'), level: 'info', source: 'fill', run: 'fill-a', unit: null, message: 'plugin introduced', code: 'plugin-introduced', arguments: {}, quoted: false, file: null, line: null, path: null, detail: null, cut: false, fields: { name: 'disk', version: '1.0.0', vertices: '4', edges: '1' } },
        // A refusal: the row keeps the error level, its sentence and the stack behind the details.
        { id: 'fill-a:fill-a.log.jsonl:2', at: Date.parse('2026-11-15T09:41:04.000Z'), level: 'error', source: 'fill', run: 'fill-a', unit: 'disk:code.file', message: 'unit not extracted: the closure needs approval', code: 'unit-not-extracted', arguments: { detail: 'the closure needs approval' }, quoted: false, file: 'snapshot.ts', line: 1, path: null, detail: 'Error: the closure needs approval\n    at startPluginProcess (src/plugin/snapshot.ts:210:11)', cut: false, fields: { unitId: 'disk:code.file', code: 'needs-approval' } },
      ],
      scanned: 3,
    },
  });
  try {
    const rows = [...page.container.querySelectorAll('[data-testid="log-row"]')];
    expect(rows).toHaveLength(3);
    const extracted = rows[0]?.querySelector('[data-testid="log-evidence"]')?.textContent ?? '';
    expect(extracted).toContain('disk:code.file');
    expect(extracted).toContain('120 мс');
    expect(extracted).toContain('вершин 3');
    expect(extracted).toContain('рёбер 2');
    // The sentence stays the row's own text; the evidence never replaces it.
    expect(rows[0]?.querySelector('[data-testid="log-message"]')?.textContent).toBe('Единица извлечена.');
    const introduced = rows[1]?.querySelector('[data-testid="log-evidence"]')?.textContent ?? '';
    expect(introduced).toContain('disk');
    expect(introduced).toContain('вершин 4');
    // The refusal's row states its unit too, and opening it names what the whole text is.
    expect(rows[2]?.querySelector('[data-testid="log-evidence"]')?.textContent).toContain('disk:code.file');
    await act(async () => { (rows[2] as HTMLElement).click(); });
    await settle(2);
    const detail = page.container.querySelector('[data-testid="log-detail"]');
    expect(detail?.querySelector('[data-testid="log-detail-label"]')?.textContent).toBe('Ошибка и стек');
    expect(detail?.querySelector('[data-testid="log-detail-raw"]')?.textContent).toContain('at startPluginProcess');
  } finally {
    await page.close();
  }
});

test('the header sentence and the run link stand apart, never glued into one word', async () => {
  await setWikiLanguage('ru');
  const page = await render();
  try {
    await choose(page, 'log-run', 'fill-a');
    const link = page.container.querySelector('[data-testid="logs-run-link"]');
    expect(link?.textContent?.startsWith(' ')).toBe(true);
    expect(link?.textContent).toBe(' Открыть запуск');
    expect(page.container.textContent).not.toContain('запусков.Открыть запуск');
  } finally {
    await page.close();
  }
});

/**
 * The live tail's summary (madarch-logs-live-tail-shown-of-scanned-m978z): the page states how many entries it shows of
 * how many it read, and a tail answer that read one more adds that one to the count it already held. An answer's own
 * `scanned` counts what that answer read, never the whole of what the page holds, so replacing the count with it made
 * the second number smaller than the first («Показано 6 записей из 1 прочитанных»).
 */
const TAIL_ENTRY = {
  id: 'fill-a:fill-a.log.jsonl:9',
  at: Date.parse('2026-11-15T09:41:09.000Z'),
  level: 'info', source: 'fill', run: 'fill-a', unit: null, message: 'a later line', code: null, arguments: {},
  quoted: false, file: null, line: null, path: null, detail: null, cut: false, fields: {},
};

test('the live tail adds what each answer read, so the shown count never exceeds the read one', async () => {
  await setWikiLanguage('ru');
  // The first page reads five entries; each tail answer reads one more and adds it to the page.
  let reads = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname !== '/graphql') return new Response('{}', { headers: { 'content-type': 'application/json' } });
    reads += 1;
    const body = reads === 1 ? ANSWER : { ...ANSWER, entries: [TAIL_ENTRY], scanned: 1, more: false };
    return new Response(JSON.stringify({ data: { logs: body } }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(LogsSection, { context: context() })); });
  await settle(10);
  try {
    expect(container.querySelector('[data-testid="log-summary"]')?.textContent).toBe('Показано 5 записей из 5 прочитанных');
    // One tail answer: it read one entry, and the page holds six.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_200)); });
    await settle(4);
    expect(container.querySelectorAll('[data-testid="log-row"]').length).toBe(6);
    expect(container.querySelector('[data-testid="log-summary"]')?.textContent).toBe('Показано 6 записей из 6 прочитанных');
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

/**
 * Overlapping answers are read once (the review of ALX-3478, finding 3): the first page read three entries and kept the
 * two newest, so it states «2 из 3». A tail answer asks again for the entries after the newest one and reads those same two
 * — it adds no row, and no entry to the count either: the page still says «2 из 3», never «2 из 5». Loading the older entry
 * the cut held brings it to «3 из 3», never to the sum of what each answer read.
 */
const THIRD_ENTRY = {
  id: 'fill-a:fill-a.log.jsonl:1',
  at: Date.parse('2026-11-15T09:41:02.000Z'),
  level: 'info', source: 'fill', run: 'fill-a', unit: null, message: 'the oldest line', code: null, arguments: {},
  quoted: false, file: null, line: null, path: null, detail: null, cut: false, fields: {},
};

test('overlapping answers add no entry to the read count twice (ALX-3478)', async () => {
  await setWikiLanguage('ru');
  const kept = [ANSWER.entries[3]!, ANSWER.entries[4]!];
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const asked = typeof init?.body === 'string' ? JSON.parse(init.body) as { variables?: Record<string, unknown> } : {};
    const variables = asked.variables ?? {};
    const body = variables['before'] !== null && variables['before'] !== undefined
      // «Старые»: the entry the first answer cut, beside the two it kept.
      ? { ...ANSWER, entries: [THIRD_ENTRY, ...kept], scanned: 3, more: false }
      // The tail: the same two entries the page already holds, read again.
      : variables['from'] !== null && variables['from'] !== undefined
        ? { ...ANSWER, entries: kept, scanned: 3, more: false }
        : { ...ANSWER, entries: kept, scanned: 3, more: true };
    return new Response(JSON.stringify({ data: { logs: body } }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(LogsSection, { context: context() })); });
  await settle(10);
  try {
    expect(container.querySelectorAll('[data-testid="log-row"]').length).toBe(2);
    expect(container.querySelector('[data-testid="log-summary"]')?.textContent).toBe('Показано 2 записей из 3 прочитанных');
    // A tail answer repeats the two entries the page holds: no row, and no entry counted twice.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_200)); });
    await settle(4);
    expect(container.querySelectorAll('[data-testid="log-row"]').length).toBe(2);
    expect(container.querySelector('[data-testid="log-summary"]')?.textContent).toBe('Показано 2 записей из 3 прочитанных');
    // The cut entry is loaded: the page shows every entry its answers read, and no count is added twice.
    await act(async () => { (container.querySelector('[data-testid="log-older"]') as HTMLElement).click(); });
    await settle(6);
    expect(container.querySelectorAll('[data-testid="log-row"]').length).toBe(3);
    expect(container.querySelector('[data-testid="log-summary"]')?.textContent).toBe('Показано 3 записей из 3 прочитанных');
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});
