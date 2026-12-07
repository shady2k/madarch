/**
 * A disabled button's reason (ALX-3114): an icon button has no room for a sentence beside it, so its reason is the tooltip
 * and the accessible description and nothing shows on the page — two paging arrows must never print «Загрузка…» twice. A
 * worded button keeps the visible reason it always had.
 */
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Button } = await import('./button.js');
afterAll(() => { GlobalRegistrator.unregister(); });

async function draw(button: Parameters<typeof Button>[0]): Promise<HTMLDivElement> {
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => { root.render(createElement(Button, button)); });
  return box;
}

test('a disabled icon button states its reason as a tooltip and a description, never as a word on the page', async () => {
  const box = await draw({ size: 'icon-sm', 'aria-label': 'Next page', disabled: true, disabledReason: 'Loading…' });
  const button = box.querySelector('button')!;
  expect(button.getAttribute('title')).toBe('Loading…');
  expect(button.disabled).toBe(true);
  const described = button.getAttribute('aria-describedby');
  expect(described).not.toBeNull();
  const reason = box.querySelector(`#${CSS.escape(described!)}`);
  expect(reason?.textContent).toBe('Loading…');
  // The words are for a screen reader and take no room: the pager's two arrows stand side by side with no text at all.
  expect(reason?.className).toContain('ui-visually-hidden');
  expect(box.textContent).toBe('Loading…');
  expect(box.querySelectorAll('span').length).toBe(1);
});

test('a worded button keeps its visible reason, and an empty reason draws no element', async () => {
  const worded = await draw({ size: 'sm', disabled: true, disabledReason: 'First file' });
  const reason = worded.querySelector('span')!;
  expect(reason.textContent).toBe('First file');
  expect(reason.className).not.toContain('ui-visually-hidden');
  expect(worded.querySelector('button')!.getAttribute('aria-describedby')).toBe(reason.id);
  const silent = await draw({ size: 'default', disabled: true, disabledReason: '' });
  expect(silent.textContent).toBe('');
  expect(silent.querySelector('span')).toBeNull();
  expect(silent.querySelector('button')!.getAttribute('aria-describedby')).toBeNull();
});
