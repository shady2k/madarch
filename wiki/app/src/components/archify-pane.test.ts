/**
 * The archify tab's colours (madarch-47vw.15): the frame's document is painted from the kit's palette, and every
 * component type keeps its own categorical fill and border. The types the server draws today are a cloud root and its
 * backend neighbours, so those two are the pair a reader sees; the rest of archify's types take their own hues too, so a
 * future kind never falls back to one grey.
 */
import { expect, test } from 'bun:test';
import { ARCHIFY_LAYERS, archifyDestination, archifyLayerPaint } from './diagram-panes/archify-pane.js';
import type { DiagramTheme } from './diagram-theme.js';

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

const theme = lightTheme(
  ['rgb(220, 235, 246)', 'rgb(230, 227, 241)', 'rgb(246, 232, 238)', 'rgb(247, 234, 231)', 'rgb(247, 240, 227)', 'rgb(238, 243, 228)', 'rgb(227, 243, 239)'],
  ['rgb(147, 195, 226)', 'rgb(179, 170, 213)', 'rgb(200, 159, 183)', 'rgb(211, 163, 153)', 'rgb(216, 187, 135)', 'rgb(160, 181, 127)', 'rgb(127, 197, 182)'],
);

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

test('an Archify frame can open only entity pages in its own product', () => {
  const origin = 'http://localhost';
  const base = '/products/example';
  const allowed = `${base}/e/code.table/uid?diagramLink=fk_example`;
  expect(archifyDestination(allowed, base, origin)).toBe(allowed);
  for (const href of [
    'https://other.test/products/example/e/code.table/uid',
    '//other.test/products/example/e/code.table/uid',
    '/products/other/e/code.table/uid',
    '/e/code.table/uid',
    '/products/example/e/code.table/%2fescape',
    '/products/example/e/%5cprobe/uid',
    '/products/example/e/../settings',
  ]) expect(archifyDestination(href, base, origin)).toBeUndefined();
});
