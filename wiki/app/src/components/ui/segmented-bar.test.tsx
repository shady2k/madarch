/**
 * The kit's segmented bar (ALX-3464): one quantity split into its categories, drawn from the kit's own tokens, with a
 * category that holds nothing kept in the legend and out of the bar.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

let root: Root | undefined;
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previousActEnvironment: boolean | undefined;
let SegmentedBar: typeof import('./segmented-bar.js').SegmentedBar;
type SegmentedBarSegment = import('./segmented-bar.js').SegmentedBarSegment;

const TOKENS: readonly SegmentedBarSegment[] = [
  { key: 'input', label: 'Вход', value: 74_304, formattedValue: '74,3 тыс.', exactValue: '74 304', paletteIndex: 1 },
  { key: 'output', label: 'Выход', value: 2_302, formattedValue: '2,3 тыс.', exactValue: '2 302', paletteIndex: 2 },
  { key: 'cacheWrite', label: 'Запись кэша', value: 0, formattedValue: '0', exactValue: '0', paletteIndex: 3 },
  { key: 'cacheRead', label: 'Чтение кэша', value: 1_064_832, formattedValue: '1,06 млн', exactValue: '1 064 832', paletteIndex: 4 },
];

beforeAll(async () => {
  GlobalRegistrator.register();
  previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  ({ SegmentedBar } = await import('./segmented-bar.js'));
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

async function render(element: ReactElement): Promise<HTMLElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(element); });
  return container;
}

const figure = (extra: Partial<import('./segmented-bar.js').SegmentedBarProps> = {}): ReactElement => (
  <SegmentedBar
    label="Токены"
    total="1,14 млн"
    totalTitle="1 141 438"
    segments={TOKENS}
    summaryLabel="Токены: всего 1 141 438"
    testId="tokens"
    {...extra}
  />
);

test('the bar draws one part per non-empty category, as wide as the values are to each other', async () => {
  const container = await render(figure());
  const parts = [...container.querySelectorAll('[data-segment]')];
  // The category worth nothing leaves the bar, so the legend keeps four rows and the bar three parts.
  expect(parts.map((part) => part.getAttribute('data-segment'))).toEqual(['input', 'output', 'cacheRead']);
  expect((parts[0] as HTMLElement).style.flexGrow).toBe('74304');
  expect((parts[2] as HTMLElement).style.flexGrow).toBe('1064832');
  // A part holding little is still drawn, and the part's colour is a categorical step of the kit, never one chosen here.
  expect((parts[1] as HTMLElement).className).toContain('min-w-[4px]');
  expect((parts[0] as HTMLElement).style.background).toBe('var(--chart-cat-1)');
  expect((parts[2] as HTMLElement).style.background).toBe('var(--chart-cat-4)');
  expect(container.querySelector('[data-segment="cacheWrite"]')).toBeNull();
});

test('the figure states the whole, its badges and every category with the number a reader scans and the one a mouse rests on', async () => {
  const container = await render(figure({ badges: ['оценка'] }));
  const total = container.querySelector('[data-total]') as HTMLElement;
  expect(total.textContent).toBe('1,14 млн');
  expect(total.title).toBe('1 141 438');
  expect(container.querySelector('[data-testid="tokens"]')?.textContent).toContain('оценка');
  const legend = [...container.querySelectorAll('[data-legend]')].map((item) => item.textContent);
  expect(legend).toEqual(['Вход74,3 тыс.', 'Выход2,3 тыс.', 'Запись кэша0', 'Чтение кэша1,06 млн']);
  expect(container.querySelector('[data-legend="cacheWrite"]')?.getAttribute('title')).toBe('Запись кэша: 0');
  expect(container.querySelector('[aria-label="Токены: всего 1 141 438"]')).not.toBeNull();
});

test('a preliminary estimate is drawn softer than a reported figure', async () => {
  const reported = await render(figure());
  expect((reported.querySelector('[data-segment="input"]') as HTMLElement).style.opacity).toBe('1');
  await act(async () => { root!.unmount(); });
  document.body.innerHTML = '';
  const estimate = await render(figure({ estimated: true }));
  expect((estimate.querySelector('[data-segment="input"]') as HTMLElement).style.opacity).toBe('0.85');
});

test('resting on a category steps the others back, so a part holding a fraction of the whole can be found', async () => {
  const container = await render(figure());
  const partOf = (key: string): HTMLElement => container.querySelector(`[data-segment="${key}"]`) as HTMLElement;
  const legendOf = (key: string): HTMLElement => container.querySelector(`[data-legend="${key}"]`) as HTMLElement;
  expect(partOf('cacheRead').style.opacity).toBe('1');
  await act(async () => { legendOf('output').dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
  // The rested category keeps its own weight while the other parts and rows step back.
  expect(partOf('output').style.opacity).toBe('1');
  expect(partOf('cacheRead').style.opacity).toBe('0.3');
  expect(legendOf('cacheRead').className).toContain('opacity-40');
  expect(legendOf('output').className).not.toContain('opacity-40');
  await act(async () => { legendOf('output').dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); });
  expect(partOf('cacheRead').style.opacity).toBe('1');
});

test('a figure whose categories are all zero keeps its legend and leaves the bar empty', async () => {
  const container = await render(figure({
    total: '0',
    segments: TOKENS.map((segment) => ({ ...segment, value: 0, formattedValue: '0', exactValue: '0' })),
  }));
  expect(container.querySelectorAll('[data-segment]')).toHaveLength(0);
  const legend = [...container.querySelectorAll('[data-legend]')];
  expect(legend.map((item) => item.textContent)).toEqual(['Вход0', 'Выход0', 'Запись кэша0', 'Чтение кэша0']);
  // The track stands, so the figure does not change height when the first tokens arrive.
  expect(container.querySelector('[data-track]')?.children).toHaveLength(0);
});

test('a figure with nothing to report says so in one line, without an empty bar', async () => {
  const container = await render(figure({ emptyText: 'Токены: не сообщены', segments: [] }));
  expect(container.textContent).toBe('Токены: не сообщены');
  expect(container.querySelector('[data-testid="tokens"]')).not.toBeNull();
  expect(container.querySelector('[data-segment]')).toBeNull();
  expect(container.querySelector('[data-legend]')).toBeNull();
});
