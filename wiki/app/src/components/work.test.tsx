import { afterAll, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { SectionContext } from './types.js';

GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { setWikiLanguage } = await import('../i18n.js');
const { WorkSection } = await import('./work.js');
beforeAll(async () => { await setWikiLanguage('en'); });
afterAll(() => { GlobalRegistrator.unregister(); });

const first = { uid: 'first', id: 'demo-a', title: 'First task', status: 'open', effectivePriority: 'p1', ready: true };
const second = { uid: 'second', id: 'demo-b', title: 'Second task', status: 'blocked', effectivePriority: 'p2', ready: false };

async function render(data: unknown, check: (container: HTMLElement, reloads: () => number) => Promise<void>) {
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  let count = 0;
  const context: SectionContext = {
    section: { id: 'work', alias: 'work', component: 'work', params: {}, on: 'root', replace: false, line: 1 },
    data, language: 'en', base: '/products/sample', busy: false, variables: {}, reload: () => { count++; },
    open: () => {}, renderSection: () => null, product: 'Sample', pageName: null, navigation: null,
  };
  try {
    await act(async () => { root.render(<WorkSection context={context} />); });
    await check(element, () => count);
  } finally {
    await act(async () => { root.unmount(); });
    element.remove();
  }
}

async function choose(element: HTMLElement, menu: string, value: string) {
  const trigger = element.querySelector<HTMLButtonElement>(`[data-testid="${menu}"]`)!;
  await act(async () => {
    trigger.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    trigger.click();
  });
  await act(async () => { document.querySelector<HTMLElement>(`[data-testid="${menu}-${value}"]`)!.click(); });
}

test('the work list offers status and priority and filters to ready work', async () => {
  await render({ items: [first, second], item: null }, async element => {
    expect(element.querySelector('[aria-label="Status: Any"]')).not.toBeNull();
    expect(element.querySelector('[aria-label="Priority: Any"]')).not.toBeNull();
    expect([...element.querySelectorAll('tbody a')].map(link => link.getAttribute('href')))
      .toEqual(['/products/sample/p/work-item?workId=first', '/products/sample/p/work-item?workId=second']);
    const visible = () => [...element.querySelectorAll('tbody a')].map(link => link.textContent);
    await choose(element, 'work-status', 'blocked');
    expect(visible()).toEqual(['Second task demo-b']);
    await choose(element, 'work-status', '');
    await choose(element, 'work-priority', 'p1');
    expect(visible()).toEqual(['First task demo-a']);
    await choose(element, 'work-priority', '');
    await act(async () => { element.querySelector<HTMLButtonElement>('[aria-pressed="false"]')!.click(); });
    expect(visible()).toEqual(['First task demo-a']);
    expect(element.querySelectorAll('h2,h3')).toHaveLength(0);
  });
});

test('the work card shows its request, relationships and comment and sends a declared transition', async () => {
  const network = globalThis.fetch;
  const calls: unknown[] = [];
  let rejected = true;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push([url, init.method, JSON.parse(String(init.body))]);
    return rejected ? Response.json({ message: 'Transition refused' }, { status: 400 }) : Response.json({});
  }) as typeof fetch;
  try {
    await render({ item: { ...first, request: { text: '  As written\n' }, values: {}, parentItem: second,
      blocks: [], blockedBy: [], comments: [{ uid: 'note', text: 'A note', author: 'Observer', at: '2026-12-11' }],
      canComment: true, transitions: ['blocked'], reservation: { id: 'hold', holder: 'person', holderName: 'Author' } } }, async (element, reloads) => {
      expect(element.textContent).toContain('  As written\n');
      expect(element.textContent).toContain('Reserved by Author');
      expect(element.textContent).toContain('A note');
      expect(element.textContent).not.toContain('Blocks');
      expect(element.querySelector('a[href="/products/sample/p/work-item?workId=second"]')).not.toBeNull();
      const transition = [...element.querySelectorAll('button')].find(button => button.textContent === 'Set status to Blocked')!;
      await act(async () => { transition.click(); });
      expect(element.textContent).toContain('Transition refused');
      expect(reloads()).toBe(0);
      rejected = false;
      await act(async () => { transition.click(); });
      expect(reloads()).toBe(1);
      expect(calls).toEqual(Array.from({ length: 2 }, () => ['/products/sample/api/work', 'POST', { action: 'status', id: 'first', status: 'blocked' }]));
    });
  } finally {
    globalThis.fetch = network;
  }
});
