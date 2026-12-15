import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';


let root: Root | undefined;
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previousActEnvironment: boolean | undefined;
let RadioGroup: typeof import('./radio-group.js').RadioGroup;
let RadioGroupItem: typeof import('./radio-group.js').RadioGroupItem;
let Progress: typeof import('./progress.js').Progress;
beforeAll(async () => {
  GlobalRegistrator.register();
  previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  ({ RadioGroup, RadioGroupItem } = await import('./radio-group.js'));
  ({ Progress } = await import('./progress.js'));
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = undefined;
  document.body.innerHTML = '';
});
afterAll(() => {
  if (previousActEnvironment === undefined) delete actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  else actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  GlobalRegistrator.unregister();
});

function mount() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  return container;
}

test('a disabled button shows its reason beside it and preserves an existing description', async () => {
  const { Button } = await import('./button.js');
  const container = mount();
  const show = (disabled: boolean) => root!.render(
    <><p id="help">Starts the current plan</p><Button disabled={disabled} disabledReason="Choose a kind first" aria-describedby="help">Start</Button></>,
  );
  await act(async () => show(true));
  const button = container.querySelector('button')!;
  const reason = button.nextElementSibling!;
  expect(button.disabled).toBe(true);
  expect(reason.textContent).toBe('Choose a kind first');
  expect(reason.hasAttribute('hidden')).toBe(false);
  expect(button.getAttribute('aria-describedby')?.split(' ')).toEqual(['help', reason.id]);
  await act(async () => show(false));
  expect(container.textContent).not.toContain('Choose a kind first');
  expect(container.querySelector('button')?.getAttribute('aria-describedby')).toBe('help');
});

test('radio exposes checked state and progress exposes bounds', async () => {
  const container = mount();
  await act(async () => { root!.render(<><RadioGroup defaultValue="en" aria-label="Language"><RadioGroupItem value="en" aria-label="English" /><RadioGroupItem value="ru" aria-label="Russian" /></RadioGroup><Progress value={25} max={50} aria-label="Published" /></>); });
  const radios = container.querySelectorAll<HTMLButtonElement>('[role="radio"]');
  await act(async () => { radios[1]!.click(); });
  expect(radios[0]?.getAttribute('aria-checked')).toBe('false');
  expect(radios[1]?.getAttribute('aria-checked')).toBe('true');
  const progress = container.querySelector('[role="progressbar"]')!;
  expect(progress.getAttribute('aria-valuenow')).toBe('25');
  expect(progress.getAttribute('aria-valuemax')).toBe('50');
});

test('segmented choice keeps one selection and honors disabled options', async () => {
  const { SegmentedChoice } = await import('./segmented-choice.js');
  const chosen: string[] = [];
  function Example({ disabled }: { disabled: boolean }) {
    const [value, setValue] = useState('one');
    return <SegmentedChoice
      label="View"
      testId="choice"
      value={value}
      options={[
        { value: 'one', label: 'Summary', testId: 'one' },
        { value: 'two', label: 'Details', testId: 'two' },
      ]}
      onChange={(next) => { chosen.push(next); setValue(next); }}
      disabled={disabled}
    />;
  }
  const container = mount();
  await act(async () => { root!.render(<Example disabled={false} />); });
  expect(container.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('View');
  const [one, two] = container.querySelectorAll('button');
  expect(one!.getAttribute('aria-checked')).toBe('true');
  await act(async () => { two!.click(); });
  await act(async () => { two!.click(); });
  expect(chosen).toEqual(['two']);
  expect(one!.getAttribute('aria-checked')).toBe('false');
  expect(two!.getAttribute('aria-checked')).toBe('true');
  await act(async () => { root!.render(<Example disabled />); });
  expect(one!.disabled).toBe(true);
  expect(two!.disabled).toBe(true);
});

test('invalid fields retain accessible names and error descriptions', async () => {
  const { Input } = await import('./input.js');
  const { Textarea } = await import('./textarea.js');
  const container = mount();
  await act(async () => { root!.render(<><p id="required">Required</p><Input aria-label="Name" aria-invalid="true" aria-describedby="required" /><Textarea aria-label="Description" aria-invalid="true" aria-describedby="required" /><RadioGroup aria-label="Language" aria-invalid="true"><RadioGroupItem value="en" aria-label="English" /></RadioGroup></>); });
  const invalid = container.querySelectorAll('[aria-invalid="true"]');
  expect(invalid.length).toBe(3);
  for (const field of invalid) expect(field.getAttribute('aria-label')).not.toBeNull();
  expect(container.querySelector('input')?.getAttribute('aria-describedby')).toBe('required');
  expect(container.querySelector('textarea')?.getAttribute('aria-describedby')).toBe('required');
});

test('the kit menu names the empty choice and reports it back (madarch-64o5.88)', async () => {
  // The kit's one-choice control is ChoiceMenu: a caller may name `''` — "no choice", a saved default — as an option,
  // and the menu reports the same empty string back when it is chosen again.
  const { ChoiceMenu } = await import('./choice-menu.js');
  const chosen: string[] = [];
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const { createElement } = await import('react');
  await act(async () => {
    root!.render(createElement(ChoiceMenu, { label: 'Agent', testId: 'kit-menu', value: '', options: [{ value: '', label: 'None' }, { value: 'claude-code', label: 'Claude Code' }], onChange: (next: string) => { chosen.push(next); } }));
  });
  const trigger = host.querySelector('[data-testid="kit-menu"]') as HTMLElement;
  expect(trigger).not.toBeNull();
  // A menu trigger is a quiet outline control, not the primary action plate.
  expect(trigger.className).toContain('bg-[var(--surface-card)]');
  expect(trigger.className).toContain('border-[var(--border-strong)]');
  expect(trigger.className).not.toContain('--action-bg');
  // The empty value stands as the chosen item, not as a missing value.
  expect(trigger.textContent).toContain('None');
  await act(async () => {
    trigger.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    trigger.click();
  });
  const other = document.querySelector('[data-testid="kit-menu-claude-code"]') as HTMLElement | null;
  expect(other).not.toBeNull();
  await act(async () => { other!.click(); });
  expect(chosen).toEqual(['claude-code']);
  // And back to the empty choice: a caller hears `''`.
  await act(async () => {
    trigger.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    trigger.click();
  });
  const none = document.querySelector('[data-testid="kit-menu-"]') as HTMLElement | null;
  expect(none).not.toBeNull();
  await act(async () => { none!.click(); });
  expect(chosen[chosen.length - 1]).toBe('');
});
