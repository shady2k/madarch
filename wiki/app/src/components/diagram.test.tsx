import { afterAll, expect, spyOn, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { SectionContext } from './types.js';
import { LIKE_C4_THEME_CSS } from './diagram-panes/likec4-pane.js';

let renderRecoveryDiagram: (() => Promise<string>) | undefined;
GlobalRegistrator.register({
  url: 'http://localhost/',
  settings: {
    fetch: {
      interceptor: {
        async beforeAsyncRequest({ request, window }) {
          if (renderRecoveryDiagram === undefined || new URL(request.url).searchParams.get('entity') !== 'recovery-example') return;
          return new window.Response(await renderRecoveryDiagram(), { headers: { 'content-type': 'text/html' } });
        },
      },
    },
  },
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { setWikiLanguage } = await import('../i18n.js');
const { DiagramSection } = await import('./diagram.js');
const { connectionGeneration, reportOffline, reportOnline, setConnectionProbe } = await import('../connection.js');
afterAll(() => { GlobalRegistrator.unregister(); });

async function settle(): Promise<void> {
  for (let at = 0; at < 8; at += 1) await act(async () => { await Promise.resolve(); });
}

function context(id: string, depth = 1, aggregateAbove = 12, language = 'en'): SectionContext {
  return {
    section: { id: 'diagram', component: 'diagram', on: 'subject', replace: false, params: { depth, aggregateAbove }, line: 1, alias: 's_diagram' },
    data: { id }, language, base: '', busy: false, variables: {}, open: () => undefined, reload: () => undefined,
    renderSection: () => null, product: null, navigation: null, pageName: null,
  };
}

for (const [source, revalidate] of [['stream', false], ['probe', true]] as const) {
  test(`connection recovery by ${source} retries one pending ER diagram and keeps a loaded frame`, async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const stopProbe = setConnectionProbe(async () => {});
    const fixture = context('recovery-example');
    const projection = { ...fixture, subject: 'recovery-example', section: { ...fixture.section, params: { variant: 'erd' } } };
    const answer = '<script id="madarch-erd-data" type="application/json">{"state":"ready","constraints":[]}</script>';
    let requests = 0;
    // The interrupted request never commits a document in its frame.
    renderRecoveryDiagram = async () => ++requests === 1 ? new Promise<string>(() => {}) : answer;
    const iframe = () => host.querySelector('iframe');
    try {
      await act(async () => { root.render(createElement(DiagramSection, { context: projection })); });
      const pending = iframe()!;
      expect(host.querySelector('[role="status"]')).not.toBeNull();
      expect(requests).toBe(1);
      const generation = connectionGeneration();
      await act(async () => { reportOffline(); });
      expect(pending.isConnected).toBe(true);
      await act(async () => { reportOnline({ revalidate }); });
      await settle();
      expect(pending.isConnected).toBe(false);
      const replacement = iframe()!;
      expect(replacement.src).toBe(pending.src);
      expect(connectionGeneration()).toBe(generation + Number(revalidate));
      expect(host.querySelector('[role="status"]')).toBeNull();
      expect(host.querySelector('[data-testid="archify-pane"]')?.hasAttribute('data-hidden')).toBe(false);
      expect(requests).toBe(2);
      await act(async () => { reportOnline({ revalidate }); });
      await act(async () => { reportOffline(); reportOnline({ revalidate }); });
      expect(replacement.isConnected).toBe(true);
      expect(requests).toBe(2);
    } finally {
      await act(async () => { root.unmount(); });
      renderRecoveryDiagram = undefined;
      stopProbe();
      host.remove();
    }
  });
}

 test('diagram answers belong to the full render address, including late answers', async () => {
  const requests: string[] = [];
  let finishOld: ((value: Response) => void) | undefined;
  globalThis.fetch = (async (url: string) => {
    requests.push(url);
    if (new URL(url, 'http://localhost').searchParams.get('entity') === 'old') {
      return await new Promise<Response>((resolve) => { finishOld = resolve; });
    }
    return new Response(JSON.stringify({ message: url }), { status: 400 });
  }) as typeof fetch;
  window.localStorage.removeItem('madarch-wiki-diagram');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const show = async (value: SectionContext): Promise<void> => {
    await act(async () => { root.render(createElement(DiagramSection, { context: value })); });
    await settle();
  };
  try {
    await show(context('old'));
    await show(context('new'));
    expect(requests).toHaveLength(2);
    await act(async () => { finishOld?.(new Response(JSON.stringify({ message: 'obsolete answer' }), { status: 400 })); });
    await settle();
    expect(container.textContent).not.toContain('obsolete answer');
    await show(context('third'));
    expect(requests).toHaveLength(3);
    await show(context('third', 2));
    expect(requests).toHaveLength(4);
    await show(context('third', 2, 8));
    expect(requests).toHaveLength(5);
    await show(context('third', 2, 8, 'ru'));
    expect(requests).toHaveLength(6);
    expect(requests[5]).toContain('lang=ru&format=likec4');
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

test('the LikeC4 palette is the kit tokens, not its own blue, and forces no single grey on the nodes', () => {
  expect(LIKE_C4_THEME_CSS).toContain('--likec4-palette-hiContrast: var(--text)');
  expect(LIKE_C4_THEME_CSS).toContain('--likec4-palette-loContrast: var(--text-secondary)');
  expect(LIKE_C4_THEME_CSS).not.toContain('--likec4-palette-fill: var(--surface-active) !important');
  expect(LIKE_C4_THEME_CSS).not.toContain('--likec4-palette-stroke: var(--border) !important');
});

test('every kind takes its own categorical colour, not one grey for all', async () => {
  const { likeC4KindSlots, likeC4PaintCss } = await import('./diagram-panes/likec4-pane.js');
  const view = { views: { index: { nodes: [{ id: 'n0', kind: 'person' }, { id: 'n1', kind: 'database' }, { id: 'n2', kind: 'person' }, { id: 'n3', kind: 'file' }] } } };
  const slots = likeC4KindSlots(view);
  expect(slots.get('n0')).toBe(slots.get('n2'));
  expect(new Set(slots.values()).size).toBe(3);
  // The shadow root gets rules, not inline styles: a node the runtime mounts late still takes its colour.
  const css = likeC4PaintCss(view, 'n0');
  for (const id of ['n0', 'n1', 'n2', 'n3']) expect(css).toContain(`[data-id="${id}"] [data-likec4-color]`);
  expect(css.match(/\[data-id=/gu)).toHaveLength(4);
  // Each kind's fill is a mix of the kit's own categorical token, and the mix's own strength follows the scheme in CSS,
  // so a scheme switch recolours the picture with no listener.
  expect(css).toContain('color-mix(in srgb, var(--chart-cat-');
  expect(css).toContain('@media (prefers-color-scheme: dark)');
  expect(css).toContain('--dg-fill: 18%;');
  expect(css).toContain('--dg-fill: 30%;');
});

test('a picture fills the window on a press, and the same figure lets a reader leave it', async () => {
  const previousFetch = globalThis.fetch;
  const fetches: string[] = [];
  globalThis.fetch = (async (url: string) => {
    fetches.push(url);
    return new Response('<!doctype html><svg></svg>', { headers: { 'content-type': 'text/html' } });
  }) as unknown as typeof fetch;
  window.localStorage.setItem('madarch-wiki-diagram', 'archify');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(DiagramSection, { context: context('uid') })); });
    await settle();
    const press = container.querySelector('[data-testid="diagram-fullscreen"]');
    expect(press).not.toBeNull();
    await act(async () => { press?.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); });
    const modal = document.querySelector('[role="dialog"]');
    expect(modal).not.toBeNull();
    expect(modal?.className).toContain('dg-fullscreen');
    const body = document.querySelector('[data-testid="diagram-fullscreen-body"]');
    expect(body).not.toBeNull();
    // The body is the modal's filling part: the picture stretches to the height it is given, never a fixed frame with the
    // rest of the modal left empty (madarch-47vw.15).
    expect(body?.className).toContain('dg-fullscreen-body');
    expect(body?.className).toContain('flex-1');
    const iframe = body?.querySelector<HTMLIFrameElement>('[data-testid="diagram-picture"] .dg-frame-box iframe.dg-iframe');
    expect(iframe?.getAttribute('src')).toContain('format=archify');
    expect(iframe?.getAttribute('src')).toContain('present=1');
    expect(fetches.filter(url => String(url).includes('format=archify'))).toEqual([]);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await Promise.resolve(); });
    expect(document.querySelector('[data-testid="diagram-fullscreen-body"]')).toBeNull();
    expect(container.querySelector('iframe')?.getAttribute('src')).not.toContain('present=1');
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
    window.localStorage.removeItem('madarch-wiki-diagram');
    globalThis.fetch = previousFetch;
  }
});

/** A database or table page's projected section: the ERD the server projects for one section of one entity. */
function erdContext(language = 'en'): SectionContext {
  return {
    section: {
      id: 'diagram', component: 'diagram', on: 'subject', replace: false, line: 1, alias: 's_diagram',
      params: {
        variant: 'erd',
        linkListTitle: { en: 'References', ru: 'Ссылки' },
        emptyText: { en: 'No tables yet.', ru: 'Таблиц пока нет.' },
      },
    },
    data: {}, subject: '11111111-1111-4111-8111-111111111111', language, base: '', busy: false, variables: {},
    open: () => undefined, reload: () => undefined, renderSection: () => null, product: null, navigation: null, pageName: null,
  };
}

test('both diagram kinds draw the one shared shell: the renderer choice and «На весь экран»', async () => {
  window.localStorage.setItem('madarch-wiki-diagram', 'archify');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(DiagramSection, { context: context('uid') })); });
    await settle();
    expect(container.querySelector('[data-testid="diagram-renderer"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="diagram-fullscreen"]')).not.toBeNull();
    await act(async () => { root.render(createElement(DiagramSection, { context: erdContext() })); });
    await settle();
    // The same control and the same full-screen press, from the ERD side of the one shell.
    expect(container.querySelector('[data-testid="diagram-renderer"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="diagram-fullscreen"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="diagram-renderer-archify"]')?.getAttribute('data-state')).toBe('on');
    const iframe = container.querySelector<HTMLIFrameElement>('[data-testid="projected-diagram"] iframe');
    expect(iframe?.getAttribute('src')).toContain('format=archify');
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
    window.localStorage.removeItem('madarch-wiki-diagram');
  }
});

test('a section that turns its picture off draws only its list of links, with no renderer control', async () => {
  const requests: string[] = [];
  const previousFetch = globalThis.fetch;
  // The picture-less section still asks the server which links its tables hold, as data: no frame is drawn.
  globalThis.fetch = (async (url: string) => {
    requests.push(url);
    return new Response(JSON.stringify({
      format: 'mermaid', state: 'disabled', source: '', links: {},
      constraints: [{ id: 'c1', pairs: [{ from: { kind: 'person', id: 'orders', label: 'orders' }, to: { kind: 'person', id: 'items', label: 'items' } }] }],
    }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const fixture = erdContext();
  const off = { ...fixture, section: { ...fixture.section, params: { ...fixture.section.params, showDiagram: false } } };
  try {
    await act(async () => { root.render(createElement(DiagramSection, { context: off })); });
    await settle();
    expect(requests.some(url => url.includes('format=mermaid'))).toBe(true);
    // No renderer choice and no «На весь экран» over a picture the page does not want.
    expect(container.querySelector('[data-testid="diagram-renderer"]')).toBeNull();
    expect(container.querySelector('[data-testid="diagram-fullscreen"]')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    // The list the section names stays.
    expect(container.querySelector('[data-testid="diagram-constraints"]')?.textContent).toContain('References');
    expect(container.querySelector('[data-testid="diagram-constraints"]')?.textContent).toContain('orders');
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
    globalThis.fetch = previousFetch;
  }
});

test('a table can draw forty pinned foreign-key source links without a GraphQL POST', async () => {
  const previousFetch = globalThis.fetch;
  const requests: string[] = [];
  const snapshot = '11111111-1111-4111-8111-111111111111';
  const from = { kind: 'example.field', id: 'items', label: 'items.order_id' };
  const to = { kind: 'example.field', id: 'orders', label: 'orders.id' };
  const sourceTrail = [{ kind: 'example.repository', label: 'shop' }];
  const evidence = { targetUid: snapshot, locator: { path: 'db/schema.sql', lineStart: 7, lineEnd: 7 } };
  const constraints = Array.from({ length: 40 }, (_, at) => ({ id: String(at), pairs: [{ from, to, evidence, sourceTrail }] }));
  globalThis.fetch = (async (url: string) => {
    requests.push(url);
    return new Response(JSON.stringify({ format: 'mermaid', state: 'disabled', source: '', links: {}, constraints }),
      { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const fixture = erdContext();
  const opened: string[] = [];
  const table = {
    ...fixture, open: (href: string) => { opened.push(href); },
    section: { ...fixture.section, params: {
      ...fixture.section.params, showDiagram: false, linkListLayout: 'table', linkEvidenceRepositoryKind: 'example.repository',
    } },
  };
  try {
    await act(async () => { root.render(createElement(DiagramSection, { context: table })); });
    await settle();
    expect(requests.filter(url => url.endsWith('/graphql'))).toHaveLength(0);
    const chips = container.querySelectorAll<HTMLAnchorElement>('[data-testid="diagram-constraints"] a[href*="/p/source-evidence"]');
    expect(chips).toHaveLength(40);
    const chip = chips[0]!;
    expect(chip.textContent).toBe('db/schema.sql:7');
    const href = new URL(chip.href);
    expect(Object.fromEntries(href.searchParams)).toEqual({ repo: 'shop', path: 'db/schema.sql', line: '7', end: '7', evidenceTarget: snapshot });
    await act(async () => { chip.click(); });
    expect(opened).toEqual([href.pathname + href.search + href.hash]);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
    globalThis.fetch = previousFetch;
  }
});

test('an engine this view cannot draw falls back to its own default and is not forgotten', async () => {
  // The reader chose LikeC4 for the neighbourhood pictures; a projected ERD has no LikeC4 picture, so it draws its own
  // default without throwing the reader's choice away.
  window.localStorage.setItem('madarch-wiki-diagram', 'likec4');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(DiagramSection, { context: erdContext() })); });
    await settle();
    const iframe = container.querySelector<HTMLIFrameElement>('[data-testid="projected-diagram"] iframe');
    expect(iframe?.getAttribute('src')).toContain('format=archify');
    expect(container.querySelector('[data-testid="diagram-renderer-mermaid"]')?.getAttribute('data-state')).toBe('off');
    expect(window.localStorage.getItem('madarch-wiki-diagram')).toBe('likec4');
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
    window.localStorage.removeItem('madarch-wiki-diagram');
  }
});

test('the ERD Mermaid engine asks the server for its text and retries a failed answer', async () => {
  const previousFetch = globalThis.fetch;
  const asked: string[] = [];
  let calls = 0;
  globalThis.fetch = (async (input: string) => {
    asked.push(String(input));
    calls += 1;
    if (calls === 1) {
      return new Response(JSON.stringify({ code: 'FAILED', message: 'the relation read was refused' }), {
        status: 500, headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ format: 'mermaid', state: 'ready', constraints: [], source: '', links: {} }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  window.localStorage.setItem('madarch-wiki-diagram', 'mermaid');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(DiagramSection, { context: erdContext() })); });
    for (let at = 0; at < 20; at += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(asked).toHaveLength(1);
    const address = new URL(asked[0]!, 'http://localhost');
    expect(address.searchParams.get('format')).toBe('mermaid');
    expect(address.searchParams.get('section')).toBe('diagram');
    expect(address.searchParams.get('entity')).toBe('11111111-1111-4111-8111-111111111111');
    expect(container.textContent).toContain('the relation read was refused');
    const retry = container.querySelector<HTMLButtonElement>('[data-testid="diagram-retry"]');
    expect(retry).not.toBeNull();
    await act(async () => { retry?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    for (let at = 0; at < 20; at += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(asked).toHaveLength(2);
    expect(container.querySelector('[data-testid="diagram-retry"]')).toBeNull();
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
    window.localStorage.removeItem('madarch-wiki-diagram');
    globalThis.fetch = previousFetch;
  }
});

test('the projected ERD fills the window with the same engine, at the dialog\'s own height', async () => {
  await setWikiLanguage('en');
  window.localStorage.setItem('madarch-wiki-diagram', 'archify');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(createElement(DiagramSection, { context: erdContext() })); });
    await settle();
    const press = container.querySelector<HTMLButtonElement>('[data-testid="diagram-fullscreen"]');
    await act(async () => { press?.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); });
    const body = document.querySelector('[data-testid="diagram-fullscreen-body"]');
    const iframe = body?.querySelector<HTMLIFrameElement>('[data-testid="diagram-picture"] iframe');
    expect(iframe?.getAttribute('src')).toContain('format=archify');
    expect(iframe?.getAttribute('src')).toContain('present=1');
    // The dialog's own close control is labelled in the reader's language, not by the catalog key it reads (ALX-2962).
    const close = document.querySelector<HTMLButtonElement>('[data-testid="diagram-fullscreen-body"]')?.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('button[aria-label]');
    expect(close?.getAttribute('aria-label')).toBe('Close');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await Promise.resolve(); });
    expect(document.querySelector('[data-testid="diagram-fullscreen-body"]')).toBeNull();
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
    window.localStorage.removeItem('madarch-wiki-diagram');
  }
});

test('the ERD filter applies to both engines and an isolated result leaves no canvas', async () => {
  await setWikiLanguage('en');
  const previousFetch = globalThis.fetch;
  const requests: URL[] = [];
  globalThis.fetch = (async (input: string) => {
    const address = new URL(input, 'http://localhost');
    requests.push(address);
    return Response.json({
      format: 'mermaid',
      state: address.searchParams.get('section') === 'single' ? 'isolated' : address.searchParams.has('hideIsolated') ? 'empty' : 'ready',
      isolatedCount: 1, constraints: [], source: '', links: {},
    });
  }) as typeof fetch;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const fixture = erdContext();
  const ctx = { ...fixture, section: { ...fixture.section, params: { ...fixture.section.params, filterIsolated: true } } };
  const press = async (testId: string) => {
    const button = host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
    expect(button).not.toBeNull();
    await act(async () => { button?.click(); });
    await settle();
  };
  try {
    window.localStorage.setItem('madarch-wiki-diagram', 'mermaid');
    await act(async () => { root.render(createElement(DiagramSection, { context: ctx })); });
    await settle();
    expect(requests[0]?.searchParams.has('hideIsolated')).toBe(false);
    await press('diagram-hide-isolated');
    expect(requests.at(-1)?.searchParams.get('hideIsolated')).toBe('1');
    expect(host.querySelector('[data-testid="diagram-hide-isolated"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(host.textContent).toContain('The graph states no links.');
    expect(host.textContent).not.toContain('No tables yet.');
    await press('diagram-renderer-archify');
    expect(host.querySelector('iframe')?.getAttribute('src')).toContain('hideIsolated=1');

    window.localStorage.setItem('madarch-wiki-diagram', 'mermaid');
    const single = { ...fixture, section: { ...fixture.section, id: 'single', params: { hideWhenIsolated: true, variant: 'erd' } } };
    await act(async () => { root.render(createElement(DiagramSection, { context: single })); });
    await settle();
    expect(host.querySelector('[data-testid="diagram-picture"]')).toBeNull();
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    window.localStorage.removeItem('madarch-wiki-diagram');
    globalThis.fetch = previousFetch;
  }
});

/**
 * The frame of a picture that is being redrawn (ALX-3114): the shell keeps the last picture it drew and lays one loader
 * inside the frame, so a change of renderer or of its parameters no longer collapses the frame and jumps the page. The
 * loading, empty and failed words stand in the frame too — one place, and the frame is the place.
 */
test('a frame being redrawn keeps the picture it had, with one loader inside it and no word above it', async () => {
  const { DiagramShell } = await import('./diagram-shell.js');
  const { createElement } = await import('react');
  const engines = [{ id: 'archify' as const, label: 'archify' }];
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let status: 'loading' | 'ready' | 'empty' | 'failed' = 'ready';
  const shell = () => createElement(DiagramShell, {
    engines, engine: engines[0]!, onEngineChange: () => undefined, status,
    emptyText: 'The graph states no links.',
    failure: createElement('div', { 'data-testid': 'failure' }, 'It could not be drawn.'),
    render: () => (status === 'ready' ? createElement('div', { 'data-testid': 'drawn' }, 'a picture') : null),
  });
  const frame = () => container.querySelector('.diagram-frame');
  const picture = () => container.querySelector('[data-testid="diagram-picture"]');
  try {
    await act(async () => { root.render(shell()); });
    expect(frame()?.getAttribute('aria-busy')).toBeNull();
    expect(frame()?.getAttribute('data-state')).toBe('ready');
    expect(picture()?.querySelector('[data-testid="drawn"]')?.textContent).toBe('a picture');
    expect(container.querySelector('[data-testid="diagram-loading"]')).toBeNull();

    // The next picture is not back yet: the frame keeps the last one, dimmed, and one loader stands inside the frame.
    status = 'loading';
    await act(async () => { root.render(shell()); });
    expect(frame()?.getAttribute('aria-busy')).toBe('true');
    expect(frame()?.getAttribute('data-state')).toBe('loading');
    expect(picture()?.querySelector('[data-testid="drawn"]')?.textContent).toBe('a picture');
    expect(picture()?.getAttribute('data-stale')).toBe('true');
    const loading = container.querySelector('[data-testid="diagram-loading"]');
    expect(loading).not.toBeNull();
    expect(loading?.closest('.diagram-frame')).not.toBeNull();
    expect(loading?.getAttribute('role')).toBe('status');
    // One place says the picture is loading, and it is the frame: no second sentence above the frame.
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);

    // The answer arrives: the loader goes and the frame is the picture's surface again.
    status = 'ready';
    await act(async () => { root.render(shell()); });
    expect(container.querySelector('[data-testid="diagram-loading"]')).toBeNull();
    expect(picture()?.getAttribute('data-stale')).toBeNull();
    expect(frame()?.getAttribute('aria-busy')).toBeNull();

    // The empty and failed states stay readable inside the frame, which keeps its place.
    status = 'empty';
    await act(async () => { root.render(shell()); });
    expect(frame()?.getAttribute('data-state')).toBe('empty');
    expect(picture()?.querySelector('.diagram-state')?.textContent).toBe('The graph states no links.');
    expect(container.querySelector('[data-testid="diagram-loading"]')).toBeNull();
    status = 'failed';
    await act(async () => { root.render(shell()); });
    expect(frame()?.getAttribute('data-state')).toBe('failed');
    expect(picture()?.querySelector('[data-testid="failure"]')).not.toBeNull();
    expect(picture()?.querySelector('[data-testid="diagram-loading"]')).toBeNull();
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

/**
 * A projected ERD whose next engine is still drawing (ALX-3119): archify answers with a frame it keeps out of the flow
 * (`data-hidden`) until its document reports ready, so the picture the frame holds must stay beside it — otherwise a tall
 * ERD loses its height on every engine change or filter press and the page jumps.
 */
test('a projected ERD being redrawn keeps the picture the frame holds beside the hidden next frame', async () => {
  await setWikiLanguage('en');
  window.localStorage.setItem('madarch-wiki-diagram', 'mermaid');
  const mermaid = (await import('mermaid')).default;
  // Mermaid's own theme variables come from the page's palette, which this environment has no computed style for.
  const initialize = spyOn(mermaid, 'initialize').mockImplementation(() => {});
  const draw = spyOn(mermaid, 'render').mockResolvedValue({ svg: '<svg data-testid="drawn-erd"></svg>', diagramType: 'er' });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({
    format: 'mermaid', state: 'ready', isolatedCount: 0, constraints: [],
    source: 'erDiagram\n  account {\n    int id\n  }', links: {},
  })) as unknown as typeof fetch;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const picture = () => container.querySelector('[data-testid="diagram-picture"]');
  const frame = () => container.querySelector('.diagram-frame');
  try {
    await act(async () => { root.render(createElement(DiagramSection, { context: erdContext() })); });
    for (let at = 0; at < 40 && picture()?.querySelector('[data-testid="drawn-erd"]') == null; at += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    }
    expect(picture()?.querySelector('[data-testid="drawn-erd"]')).not.toBeNull();
    expect(frame()?.getAttribute('data-state')).toBe('ready');
    // The reader asks for archify: its frame mounts hidden to load its document, and the drawn picture keeps the frame.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="diagram-renderer-archify"]')?.click();
      await Promise.resolve();
    });
    const next = picture()?.querySelector('[data-testid="archify-pane"]');
    expect(next?.getAttribute('data-hidden')).toBe('true');
    expect(picture()?.querySelector('[data-testid="drawn-erd"]')).not.toBeNull();
    expect(picture()?.getAttribute('data-stale')).toBe('true');
    expect(frame()?.getAttribute('data-state')).toBe('loading');
    expect(frame()?.getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('[data-testid="diagram-loading"]')?.closest('.diagram-frame')).not.toBeNull();
  } finally {
    await act(async () => { root.unmount(); });
    draw.mockRestore();
    initialize.mockRestore();
    container.remove();
    window.localStorage.removeItem('madarch-wiki-diagram');
    globalThis.fetch = previousFetch;
  }
});

/**
 * The read a diagram starts belongs to its picture (ALX-3119): a page that leaves a diagram while its renderer is still
 * answering cancels that read, so no request outlives the surface it drew for and no abort is raised after the next test
 * file has already taken the environment down.
 */
test('a page that leaves a diagram cancels the read it started', async () => {
  const previousFetch = globalThis.fetch;
  const signals: AbortSignal[] = [];
  globalThis.fetch = ((_input: string, init?: { signal?: AbortSignal }) => {
    if (init?.signal !== undefined) signals.push(init.signal);
    return new Promise<Response>(() => { /* an answer that never comes */ });
  }) as unknown as typeof fetch;
  const mountAndLeave = async (fixture: SectionContext): Promise<void> => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => { root.render(createElement(DiagramSection, { context: fixture })); });
      await settle();
      expect(signals.length).toBeGreaterThan(0);
      expect(signals.at(-1)?.aborted).toBe(false);
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
    }
    expect(signals.at(-1)?.aborted).toBe(true);
  };
  try {
    // The projected ERD's Mermaid read, then the neighbourhood picture's own renderer read.
    window.localStorage.setItem('madarch-wiki-diagram', 'mermaid');
    await mountAndLeave(erdContext());
    window.localStorage.setItem('madarch-wiki-diagram', 'likec4');
    await mountAndLeave(context('uid'));
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  } finally {
    window.localStorage.removeItem('madarch-wiki-diagram');
    globalThis.fetch = previousFetch;
  }
});

/**
 * A section whose template names the links a picture needs (`hideWhenEmpty`, ALX-3114): the counts its own query read
 * decide whether there is a picture, so the component draws nothing at all for a column that holds none of them.
 */
test('a diagram section whose links are all absent draws nothing at all', async () => {
  const { diagramDrawsNothing } = await import('./diagram.js');
  const params = { depth: 1, hideWhenEmpty: ['refersTo', 'referredBy', 'inIndex'] };
  const empty = { refersTo: { totalCount: 0 }, referredBy: { totalCount: 0 }, inIndex: { totalCount: 0 } };
  expect(diagramDrawsNothing(params, empty)).toBe(true);
  expect(diagramDrawsNothing(params, { ...empty, inIndex: { totalCount: 2 } })).toBe(false);
  // A path the answer does not hold is no link, and a section that names no paths is drawn as it always was.
  expect(diagramDrawsNothing(params, {})).toBe(true);
  expect(diagramDrawsNothing({ depth: 1 }, empty)).toBe(false);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const fixture = context('uid');
  try {
    await act(async () => {
      root.render(createElement(DiagramSection, {
        context: { ...fixture, data: { id: 'uid', ...empty }, section: { ...fixture.section, params } },
      }));
    });
    expect(container.innerHTML).toBe('');
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});
