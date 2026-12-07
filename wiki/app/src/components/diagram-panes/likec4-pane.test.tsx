import { afterAll, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createElement, useLayoutEffect, useRef, act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let click: ((event: { node: { id: string } }) => void) | undefined;
mock.module('likec4/model', () => ({ LikeC4Model: { create: () => ({}) } }));
mock.module('likec4/react', () => ({
  LikeC4ModelProvider: ({ children }: { children: ReactNode }) => children,
  ReactLikeC4: ({ className, children }: { className: string; children: ReactNode }) => {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => { ref.current?.attachShadow({ mode: 'open' }); }, []);
    return createElement('div', { ref, className }, children);
  },
  useDiagram: () => ({}),
  useOnDiagramEvent: (_name: string, handler: typeof click) => { click = handler; },
}));
await import('../../i18n.js');
const { LikeC4Pane, LIKE_C4_THEME_CSS } = await import('./likec4-pane.js');
afterAll(() => { mock.restore(); GlobalRegistrator.unregister(); });

test('mounts the LikeC4 host, themes its shadow root, and opens a selected node', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const opened: string[] = [];
  try {
    await act(async () => { root.render(createElement(LikeC4Pane, { answer: { view: {}, links: { n0: '/node' } } as never, open: (path: string) => opened.push(path), onDraw: () => undefined, onFailure: () => undefined })); });
    for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
    const host = container.querySelector('.dg-likec4-view');
    expect(host).not.toBeNull();
    expect(host?.shadowRoot?.querySelector('style[data-madarch-likec4-theme]')?.textContent).toBe(LIKE_C4_THEME_CSS);
    expect(host?.shadowRoot?.querySelector('style[data-madarch-likec4-colours]')).not.toBeNull();
    expect(click).toBeDefined();
    await act(async () => { click?.({ node: { id: 'n0' } }); });
    expect(opened).toEqual(['/node']);
  } finally {
    await act(async () => { root.unmount(); });
    container.remove();
  }
});
