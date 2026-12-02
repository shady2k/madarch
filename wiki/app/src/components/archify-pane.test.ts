/**
 * The archify tab's colours (madarch-47vw.15): the frame's document is painted from the kit's palette, and every
 * component type keeps its own categorical fill and border. The types the server draws today are a cloud root and its
 * backend neighbours, so those two are the pair a reader sees; the rest of archify's types take their own hues too, so a
 * future kind never falls back to one grey.
 */
import { expect, test } from 'bun:test';
import { ARCHIFY_LAYERS, archifyLayerPaint } from './diagram-panes/archify-pane.js';
import { diagramPalette } from './diagram-theme.js';

const CATEGORIES = ['#3a92cb', '#7465b3', '#a15489', '#bb6053', '#b8882c', '#567923', '#008671'];

const theme = diagramPalette((name) => name.startsWith('--chart-cat-')
  ? CATEGORIES[Number(name.slice('--chart-cat-'.length)) - 1]!
  : ({
    '--surface-page': '#ffffff',
    '--text': '#2e3034',
    '--text-muted': '#6e7178',
    '--border': '#e4e5e8',
    '--surface-card': '#ffffff',
    '--surface-soft': '#f7f7f8',
  })[name] ?? '#ffffff', 'light');

test('each archify component type has its own fill and border', () => {
  const paint = archifyLayerPaint(theme);
  expect(Object.keys(paint)).toHaveLength(ARCHIFY_LAYERS.length * 2);
  for (const layer of ARCHIFY_LAYERS) {
    expect(paint[`--${layer}-fill`], layer).toMatch(/^rgb\(/u);
    expect(paint[`--${layer}-stroke`], layer).toMatch(/^rgb\(/u);
  }
  expect(new Set(ARCHIFY_LAYERS.map((layer) => paint[`--${layer}-fill`])).size).toBe(ARCHIFY_LAYERS.length);
  expect(new Set(ARCHIFY_LAYERS.map((layer) => paint[`--${layer}-stroke`])).size).toBe(ARCHIFY_LAYERS.length);
});

test('the cloud root and its backend neighbours never read alike', () => {
  const paint = archifyLayerPaint(theme);
  expect(paint['--cloud-fill']).not.toBe(paint['--backend-fill']);
  expect(paint['--cloud-stroke']).not.toBe(paint['--backend-stroke']);
});
