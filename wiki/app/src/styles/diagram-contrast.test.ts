/**
 * The diagram palette's contrast and its colour (madarch-64o5.96, madarch-47vw.15): every renderer draws node labels,
 * edge labels and the focus node from the kit's tokens of the scheme, so the pairs are computed here from tokens.css
 * itself and held to WCAG AA (4.5:1 for text); and the node fills are the kit's categorical hues, tinted over the page, so
 * distinct kinds never collapse into one grey. A scheme whose token pair drops under AA, or whose palette loses its hues,
 * fails this test, not a walk.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIAGRAM_CATEGORY_TOKENS, DIAGRAM_TINT, tintOf } from '../components/diagram-theme.js';

const here = dirname(fileURLToPath(import.meta.url));

/** One colour as red, green, blue and alpha (0–255, alpha 0–1), from `rgb()`, `rgba()` or `#rgb[a]`/`#rrggbb[aa]`. */
function colourOf(value: string): { r: number; g: number; b: number; a: number } | undefined {
  const text = value.trim();
  const hex = /^#([0-9a-f]{3,8})$/iu.exec(text);
  if (hex !== null) {
    const digits = hex[1]!;
    const at = (start: number, length: number): number => parseInt(digits.slice(start, start + length), 16);
    if (digits.length === 3 || digits.length === 4) return { r: at(0, 1) * 17, g: at(1, 1) * 17, b: at(2, 1) * 17, a: digits.length === 4 ? (at(3, 1) * 17) / 255 : 1 };
    if (digits.length === 6 || digits.length === 8) return { r: at(0, 2), g: at(2, 2), b: at(4, 2), a: digits.length === 8 ? at(6, 2) / 255 : 1 };
    return undefined;
  }
  const rgba = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/iu.exec(text);
  if (rgba === null) return undefined;
  return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a: rgba[4] === undefined ? 1 : Number(rgba[4]) };
}

/** A colour laid over an opaque ground, the way a translucent token paints. */
function over(value: string, ground: string): { r: number; g: number; b: number } | undefined {
  const top = colourOf(value);
  const under = colourOf(ground);
  if (top === undefined || under === undefined) return undefined;
  const mix = (one: number, two: number): number => Math.round(one * top.a + two * (1 - top.a));
  return { r: mix(top.r, under.r), g: mix(top.g, under.g), b: mix(top.b, under.b) };
}

/** The relative luminance of a colour. */
function luminance(colour: { r: number; g: number; b: number }): number {
  const channel = (value: number): number => {
    const held = value / 255;
    return held <= 0.03928 ? held / 12.92 : ((held + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);
}

/** WCAG 2.1 contrast between two opaque colours; 1–21. */
function contrastRatio(first: { r: number; g: number; b: number }, second: { r: number; g: number; b: number }): number {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const tokensCss = readFileSync(join(here, 'tokens.css'), 'utf8');

/** The variables a CSS block sets, as name → value. */
function variablesOf(block: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of block.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/gu)) found[match[1]!] = match[2]!.trim();
  return found;
}

/** The light block (the first `:root`) and the dark block (inside the media query). */
function schemes(): { light: Record<string, string>; dark: Record<string, string> } {
  const darkAt = tokensCss.indexOf('@media (prefers-color-scheme: dark)');
  const light = variablesOf(tokensCss.slice(0, darkAt < 0 ? tokensCss.length : darkAt));
  const dark = variablesOf(darkAt < 0 ? '' : tokensCss.slice(darkAt));
  return { light, dark };
}

/** The node colours the renderers are handed in one scheme: the module's own tint over the sheet's tokens. */
function palette(vars: Record<string, string>, scheme: 'light' | 'dark'): { fills: string[]; strokes: string[]; canvas: string; nodeText: string; edgeLabelBg: string; focusFill: string } {
  const resolve = (name: string): string => {
    let value = vars[name] ?? '';
    while (/^var\((--[a-z0-9-]+)\)$/u.test(value)) value = vars[/^var\((--[a-z0-9-]+)\)$/u.exec(value)![1]!] ?? value;
    return value;
  };
  const canvas = resolve('--surface-page');
  return {
    fills: DIAGRAM_CATEGORY_TOKENS.map((name) => tintOf(canvas, resolve(name), DIAGRAM_TINT.fill[scheme])),
    strokes: DIAGRAM_CATEGORY_TOKENS.map((name) => tintOf(canvas, resolve(name), DIAGRAM_TINT.stroke[scheme])),
    canvas,
    nodeText: resolve('--text'),
    edgeLabelBg: resolve('--surface-card'),
    focusFill: resolve('--surface-soft'),
  };
}

/** A colour's WCAG contrast against a token that may be translucent, laid over the canvas the way it paints. */
function ratio(text: string, ground: string, canvas: string): number {
  const laid = over(ground, canvas)!;
  return contrastRatio(colourOf(text)!, laid);
}

describe('the diagram palette holds AA contrast in both schemes', () => {
  for (const [scheme, vars] of Object.entries(schemes()) as ['light' | 'dark', Record<string, string>][]) {
    test(`${scheme}: a node's label reads against every categorical fill, an edge label against its chip, the focus node against its fill`, () => {
      const held = palette(vars, scheme);
      const grounds: [string, string][] = [...held.fills.map((fill, at): [string, string] => [`node ${String(at + 1)}`, fill]), ['edge label', held.edgeLabelBg], ['focus node', held.focusFill]];
      for (const [what, ground] of grounds) {
        const value = ratio(held.nodeText, ground, held.canvas);
        expect(value, `${scheme} ${what}: ${held.nodeText} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  for (const [scheme, vars] of Object.entries(schemes()) as ['light' | 'dark', Record<string, string>][]) {
    test(`${scheme}: the node fills keep the kit's hues apart, never one grey for every node`, () => {
      const held = palette(vars, scheme);
      expect(held.fills).toHaveLength(DIAGRAM_CATEGORY_TOKENS.length);
      expect(held.strokes).toHaveLength(DIAGRAM_CATEGORY_TOKENS.length);
      expect(new Set(held.fills).size, `${scheme} fills: ${held.fills.join(', ')}`).toBe(DIAGRAM_CATEGORY_TOKENS.length);
      expect(new Set(held.strokes).size, `${scheme} strokes: ${held.strokes.join(', ')}`).toBe(DIAGRAM_CATEGORY_TOKENS.length);
      // A hue, not a grey: the three channels of a fill must not sit within a few steps of each other.
      for (const [at, fill] of held.fills.entries()) {
        const channels = [colourOf(fill)!.r, colourOf(fill)!.g, colourOf(fill)!.b];
        expect(Math.max(...channels) - Math.min(...channels), `${scheme} fill ${String(at + 1)}: ${fill}`).toBeGreaterThanOrEqual(10);
      }
      // The tints stay apart from the page they are laid on, so a node reads as a node.
      for (const fill of held.fills) expect(fill, `${scheme}: ${fill} on ${held.canvas}`).not.toBe(held.canvas);
    });
  }

  for (const [scheme, vars] of Object.entries(schemes())) {
    test(`${scheme}: every source token reads against the code background`, () => {
      const canvas = (() => { let value = vars['--code-bg'] ?? ''; for (let at = 0; at < 8 && /^var\((--[a-z0-9-]+)\)$/u.test(value); at += 1) value = vars[/^var\((--[a-z0-9-]+)\)$/u.exec(value)![1]!] ?? value; return value; })();
      const ground = over(canvas, vars['--surface-page'] ?? '#fff')!;
      for (const name of ['--syntax-comment', '--syntax-string', '--syntax-keyword', '--syntax-number', '--syntax-function', '--syntax-type']) {
        const value = vars[name];
        expect(value, `${scheme} ${name}`).toBeDefined();
        const contrast = contrastRatio(colourOf(value!)!, ground);
        expect(contrast, `${scheme} ${name}: ${value} on ${canvas}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  test('the palette names every token the renderers are handed', () => {
    const { light } = schemes();
    for (const name of ['--surface-page', '--surface-card', '--surface-soft', '--text', '--text-muted', '--border', ...DIAGRAM_CATEGORY_TOKENS]) {
      expect(light[name], name).toBeDefined();
    }
  });
});
