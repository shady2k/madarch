/**
 * The Mermaid pane's tooltips (madarch-64o5.96): Mermaid returns the handlers that attach them with the drawn picture,
 * and the pane must call them on the frame it rendered into — a shortened label keeps its whole path as the hover text
 * only through those handlers.
 */
import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const bound: Element[] = [];
mock.module('mermaid', () => ({
  default: {
    initialize: (): void => undefined,
    render: async (): Promise<{ svg: string; bindFunctions: (element: Element) => void }> => ({
      svg: '<svg width="2000" height="3000"><g class="node"><a xlink:href="/e/demo.file/1"><text>index.ts</text></a></g></svg>',
      bindFunctions: (element: Element): void => { bound.push(element); },
    }),
  },
}));
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { MermaidPane } = await import('../components/diagram-panes/mermaid-pane.js');
import type { DiagramTheme } from '../components/diagram-theme.js';

/** The palette the test paints the renderer with: seven distinct categorical fills, the kit's light-scheme tokens. */
function lightTheme(fills: readonly string[], strokes: readonly string[]): DiagramTheme {
  return {
    scheme: 'light',
    canvas: '#ffffff',
    fills,
    strokes,
    nodeBorder: '#e4e5e8',
    nodeText: '#2e3034',
    nodeMuted: '#5c5e66',
    edge: '#6e7178',
    edgeLabelBg: '#ffffff',
    edgeLabelText: '#2e3034',
    focusFill: '#f7f7f8',
    focusBorder: '#2e3034',
  };
}


afterAll(() => { GlobalRegistrator.unregister(); });

test('the drawn picture\'s own handlers are called on the frame, so its tooltips attach', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(createElement(MermaidPane, { answer: { format: 'mermaid', entity: { id: '1', kind: 'demo.file', label: 'index.ts' }, depth: 1, folded: 0, truncated: false, source: 'flowchart LR' }, open: () => undefined }));
    });
    for (let at = 0; at < 10; at += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    const frame = container.querySelector('[data-testid="mermaid-pane"]');
    expect(frame).not.toBeNull();
    expect(bound).toContain(frame as Element);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});

test('Fit measures the box cap, not the picture it just fitted, and is idempotent', async () => {
  class FakeObserver {
    static callback: (() => void) | undefined;
    constructor(callback: () => void) { FakeObserver.callback = callback; }
    observe(): void { /* the test calls the callback */ }
    disconnect(): void { /* the pane owns it */ }
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeObserver as unknown as typeof ResizeObserver;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(createElement(MermaidPane, { answer: { format: 'mermaid', entity: { id: '1', kind: 'demo.file', label: 'index.ts' }, depth: 1, folded: 0, truncated: false, source: 'flowchart LR' }, open: () => undefined }));
    });
    for (let at = 0; at < 10; at += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    const frame = container.querySelector('[data-testid="mermaid-pane"]') as HTMLElement;
    Object.defineProperty(frame, 'clientWidth', { configurable: true, value: 800 });
    Object.defineProperty(frame, 'clientHeight', { configurable: true, value: 648 });
    frame.style.maxHeight = '648px';
    await act(async () => { FakeObserver.callback?.(); });
    const first = (frame.firstElementChild as HTMLElement | null)?.style.zoom;
    // The box's own height is the picture's scaled height once fitted; Fit must not read it again.
    Object.defineProperty(frame, 'clientHeight', { configurable: true, value: 646 });
    await act(async () => { FakeObserver.callback?.(); });
    const second = (frame.firstElementChild as HTMLElement | null)?.style.zoom;
    expect(second).toBe(first);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = undefined;
  }
});

test('the three node slots take their own categorical hues, never one grey', async () => {
  const { mermaidThemeVariables } = await import('./diagram-panes/mermaid-pane.js');
  const theme = lightTheme(['rgb(220, 235, 246)', 'rgb(230, 227, 241)', 'rgb(246, 232, 238)'], ['rgb(147, 195, 226)', 'rgb(179, 170, 213)', 'rgb(200, 159, 183)']);
  const vars = mermaidThemeVariables(theme);
  expect(vars['primaryColor']).toBe(theme.fills[0]);
  expect(vars['secondaryColor']).toBe(theme.fills[1]);
  expect(vars['tertiaryColor']).toBe(theme.fills[2]);
  expect(new Set([vars['primaryColor'], vars['secondaryColor'], vars['tertiaryColor']]).size).toBe(3);
  expect(vars['primaryColor']).not.toBe('#e7e9eb');
  expect(vars['primaryBorderColor']).toBe(theme.strokes[0]);
  expect(vars['secondaryBorderColor']).toBe(theme.strokes[1]);
  expect(vars['tertiaryBorderColor']).toBe(theme.strokes[2]);
  expect(vars['background']).toBe(theme.canvas);
  expect(vars['primaryTextColor']).toBe(theme.nodeText);
});

test('an ERD box is a link to its table\'s page, and only the entities the server named', async () => {
  const { linkErdEntities } = await import('./diagram-panes/mermaid-pane.js');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><g class="node default" id="d1-entity-entity_aaa-0">'
    + '<g class="outer-path"><path d="M0 0"/></g><text class="er entityLabel">items</text></g>'
    + '<g class="node default" id="d1-entity-entity_bbb-1"><text class="er entityLabel">orders</text></g>'
    + '<g class="node default" id="d1-entity-entity_ccc-2"><text class="er entityLabel">unused</text></g></svg>';
  const linked = linkErdEntities(svg, { entity_aaa: '/products/example/e/code.table/1', entity_bbb: '/products/example/e/code.table/2' });
  const holder = document.createElement('div');
  holder.innerHTML = linked;
  const anchors = [...holder.querySelectorAll('a')];
  expect(anchors.map(anchor => anchor.getAttribute('href'))).toEqual(['/products/example/e/code.table/1', '/products/example/e/code.table/2']);
  expect(anchors.map(anchor => anchor.textContent)).toEqual(['items', 'orders']);
  // A box the map does not name stays plain text a reader cannot mistake for a link.
  const unused = holder.querySelector('g[id*="entity_ccc"]');
  expect(unused?.querySelector('a')).toBeNull();
  expect(unused?.querySelector('text')?.textContent).toBe('unused');
});
