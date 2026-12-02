import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { SectionContext } from './types.js';
import { LIKE_C4_THEME_CSS } from './diagram-panes/likec4-pane.js';

GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
await import('../i18n.js');
const { DiagramSection } = await import('./diagram.js');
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
  const { likeC4KindPaints, likeC4PaintCss } = await import('./diagram-panes/likec4-pane.js');
  const { diagramPalette } = await import('./diagram-theme.js');
  const theme = diagramPalette((name) => name.startsWith('--chart-cat-')
    ? ['#3a92cb', '#7465b3', '#a15489', '#bb6053', '#b8882c', '#567923', '#008671'][Number(name.slice('--chart-cat-'.length)) - 1]!
    : ({ '--surface-page': '#ffffff', '--text': '#2e3034', '--text-muted': '#6e7178', '--border': '#e4e5e8' })[name] ?? '#ffffff', 'light');
  const view = { views: { index: { nodes: [{ id: 'n0', kind: 'person' }, { id: 'n1', kind: 'database' }, { id: 'n2', kind: 'person' }] } } };
  const paints = likeC4KindPaints(view, theme);
  expect(paints.get('n0')).toEqual(paints.get('n2'));
  expect(paints.get('n0')!.fill).not.toBe(paints.get('n1')!.fill);
  expect(paints.get('n0')!.stroke).not.toBe(paints.get('n1')!.stroke);
  for (const paint of paints.values()) expect(paint.fill).toMatch(/^rgb\(/u);
  // The shadow root gets rules, not inline styles: a node the runtime mounts late still takes its colour.
  const css = likeC4PaintCss(view, theme, 'n0');
  expect(css).toContain('[data-id="n1"]');
  expect(css).toContain(paints.get('n1')!.fill);
  expect(css).toContain(`[data-id="n0"] { --likec4-palette-fill: ${theme.focusFill}`);
  expect(css.match(/\[data-id=/gu)).toHaveLength(3);
  // The runtime's own element carries the colour name; the rule stands on the node around it, which its shapes inherit.
  expect(css).not.toContain('data-likec4-color');
});

test('a picture fills the window on a press, and the same figure lets a reader leave it', async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ code: 'FAILED' }), { status: 500 })) as unknown as typeof fetch;
  try { window.localStorage.removeItem('madarch-wiki-diagram'); } catch { /* no storage */ }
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
    expect(body?.querySelector('[data-testid="diagram-picture"]')).not.toBeNull();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await Promise.resolve(); });
    expect(document.querySelector('[data-testid="diagram-fullscreen-body"]')).toBeNull();
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});
