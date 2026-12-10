/** The kit's segmented bar states (ALX-3474): the parts of a whole, its own total, and what a reader is told at zero. */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

let root: Root | undefined;
const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previous: boolean | undefined;
let bar: typeof import('./segmented-bar.js');
let TooltipProvider: typeof import('./tooltip.js').TooltipProvider;
let i18n: typeof import('../../i18n.js').i18n;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/' });
  previous = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  bar = await import('./segmented-bar.js');
  ({ TooltipProvider } = await import('./tooltip.js'));
  ({ i18n } = await import('../../i18n.js'));
  await i18n.changeLanguage('ru');
});
afterEach(async () => { await act(async () => { root?.unmount(); }); root = undefined; document.body.innerHTML = ''; });
afterAll(() => {
  if (previous === undefined) delete environment.IS_REACT_ACT_ENVIRONMENT; else environment.IS_REACT_ACT_ENVIRONMENT = previous;
  GlobalRegistrator.unregister();
});

/** The run of ALX-3464: a cache read that carries almost the whole spend, and a part small enough to lose its width. */
const USAGE: readonly import('./segmented-bar.js').SegmentedBarSegment[] = [
  { key: 'input', label: 'Вход', value: 74_304, formattedValue: '74,3 тыс.', exactValue: '74 304', paletteIndex: 1 },
  { key: 'output', label: 'Выход', value: 2_302, formattedValue: '2,3 тыс.', exactValue: '2 302', paletteIndex: 2 },
  { key: 'cacheWrite', label: 'Запись кэша', value: 0, formattedValue: '0', exactValue: '0', paletteIndex: 3 },
  { key: 'cacheRead', label: 'Чтение кэша', value: 1_064_832, formattedValue: '1,06 млн', exactValue: '1 064 832', paletteIndex: 4 },
];

async function render(props: import('./segmented-bar.js').SegmentedBarProps): Promise<HTMLElement> {
  const container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  const element = createElement(bar.SegmentedBar, props) as ReactElement;
  await act(async () => { root!.render(createElement(TooltipProvider, null, element)); });
  return container;
}

function strips(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[data-part="strip"]')];
}

test('a finished spend shows every non-zero part, keeps a small one visible, and quietens the zero', async () => {
  const container = await render({ label: 'Токены', total: '1,14 млн', totalTitle: 'Всего: 1 141 438 токенов', segments: USAGE, summaryLabel: 'Токены по категориям' });
  expect(container.querySelector('[data-state]')?.getAttribute('data-state')).toBe('filled');
  expect(container.textContent).toContain('1,14 млн');
  // The zero part is no strip at all: the bar carries no empty slot between its neighbours.
  const drawn = strips(container);
  expect(drawn.map((strip) => strip.getAttribute('data-segment'))).toEqual(['input', 'output', 'cacheRead']);
  // A part of 0.2% stays on screen beside the 93% one, and keeps its colour.
  const small = drawn.find((strip) => strip.getAttribute('data-segment') === 'output');
  expect(small?.style.minWidth).toBe('4px');
  expect(drawn.map((strip) => strip.style.flexGrow)).toEqual(['74304', '2302', '1064832']);
  expect(drawn.map((strip) => strip.style.background)).toEqual(['var(--chart-cat-1)', 'var(--chart-cat-2)', 'var(--chart-cat-4)']);
  // All four categories stand in the legend, in their fixed order, and the zero one is written quietly.
  const legend = [...container.querySelectorAll<HTMLElement>('[data-part="legend-item"]')];
  expect(legend.map((item) => item.getAttribute('data-segment'))).toEqual(['input', 'output', 'cacheWrite', 'cacheRead']);
  expect(legend.filter((item) => item.getAttribute('data-zero') === 'true')).toHaveLength(1);
  expect(legend[2]?.textContent).toContain('Запись кэша');
  expect(legend[2]?.textContent).toContain('0');
  expect(legend[1]?.textContent).toContain('2,3 тыс.');
});

test('the header states the run\'s own total, while a part\'s share is of the parts\' sum', async () => {
  // A provider whose total is not the four parts summed (command-pages.test.tsx's own exchange: 340 against 440).
  const parts: readonly import('./segmented-bar.js').SegmentedBarSegment[] = [
    { key: 'input', label: 'Вход', value: 300, formattedValue: '300', exactValue: '300', paletteIndex: 1 },
    { key: 'output', label: 'Выход', value: 40, formattedValue: '40', exactValue: '40', paletteIndex: 2 },
    { key: 'cacheWrite', label: 'Запись кэша', value: 25, formattedValue: '25', exactValue: '25', paletteIndex: 3 },
    { key: 'cacheRead', label: 'Чтение кэша', value: 75, formattedValue: '75', exactValue: '75', paletteIndex: 4 },
  ];
  const container = await render({ label: 'Токены', total: '340', segments: parts, summaryLabel: 'Токены по категориям' });
  expect(container.textContent).toContain('340');
  expect(strips(container).map((strip) => strip.style.flexGrow)).toEqual(['300', '40', '25', '75']);
  // The share is read of 440, never of 340: 300 of the parts is 68.2% of what the parts hold.
  expect(bar.formatShare(300, 440, 'ru')).toBe('68,2%');
  expect(bar.formatShare(1_064_832, 1_141_438, 'ru')).toBe('93,3%');
  expect(bar.formatShare(2_302, 1_141_438, 'ru')).toBe('0,2%');
  expect(bar.formatShare(2, 1_141_438, 'ru')).toBe('< 0,1%');
});

test('a run that has spent nothing yet still holds the bar\'s height: an empty track and four quiet categories', async () => {
  const zeroed = USAGE.map((segment) => ({ ...segment, value: 0, formattedValue: '0', exactValue: '0' }));
  const container = await render({ label: 'Токены', total: '0', badges: ['оценка'], segments: zeroed, summaryLabel: 'Токены по категориям' });
  expect(container.querySelector('[data-state]')?.getAttribute('data-state')).toBe('empty');
  expect(container.querySelector('[data-part="track"]')).not.toBeNull();
  expect(strips(container)).toHaveLength(0);
  const legend = [...container.querySelectorAll<HTMLElement>('[data-part="legend-item"]')];
  expect(legend).toHaveLength(4);
  expect(legend.every((item) => item.getAttribute('data-zero') === 'true')).toBe(true);
  expect(container.textContent).toContain('оценка');
});

test('an estimate is marked by its badge and drawn softly, never as a report', async () => {
  const estimate = USAGE.map((segment) => (segment.key === 'input' ? segment : { ...segment, value: 0, formattedValue: '0', exactValue: '0' }));
  const container = await render({ label: 'Токены', total: '232', badges: ['оценка'], segments: estimate, estimated: true, summaryLabel: 'Токены по категориям' });
  expect(container.textContent).toContain('оценка');
  const drawn = strips(container);
  expect(drawn).toHaveLength(1);
  expect(drawn[0]?.style.opacity).toBe('0.85');
});

test('a run whose turns reported no tokens says so once, with no empty bar to read', async () => {
  const container = await render({ label: 'Токены', total: '', segments: [], emptyText: 'Токены: не сообщены', summaryLabel: 'Токены: не сообщены' });
  expect(container.querySelector('[data-state]')?.getAttribute('data-state')).toBe('unknown');
  expect(container.textContent).toBe('Токены: не сообщены');
  expect(container.querySelector('[data-part="track"]')).toBeNull();
  expect(container.querySelectorAll('[data-part="legend-item"]')).toHaveLength(0);
});

test('the bar names itself for a screen reader, and carries the page\'s own test id', async () => {
  const container = await render({ label: 'Токены', total: '232', segments: USAGE, summaryLabel: 'Токены по категориям: вход 74 304', space: { top: 2 }, 'data-testid': 'fill-run-tokens' });
  const named = container.querySelector('[role="img"]');
  expect(named?.getAttribute('aria-label')).toBe('Токены по категориям: вход 74 304');
  expect(container.firstElementChild?.getAttribute('data-testid')).toBe('fill-run-tokens');
});
