/**
 * The frame's loading marks in the designer's numbers (ALX-3148, item 1; the verdict of ALX-3435, applied by ALX-3440): a
 * two-pixel strip whose track is transparent and whose runner is the ink at 70 %, a hundred and fifty milliseconds of fade
 * as it arrives, and no mark on the held page itself — the translucent page belongs to the offline state alone, so the page
 * does not dim when the strip appears. A cold open shows a 24 px spinner in the optical centre of the work area.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const indexCss = readFileSync(join(here, 'index.css'), 'utf8');

/** One rule's body, by the last line of its selector list, matched without a parser (see catalogue-layout.test.ts). */
const rule = (selector: string): string => {
  const text = indexCss.replace(/\/\*[\s\S]*?\*\//gu, '');
  for (const held of text.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const names = (held[1] ?? '').split(',').map((one) => (one.trim().split('\n').pop() ?? '').trim());
    if (names.includes(selector)) return held[2] ?? '';
  }
  return '';
};

/**
 * The reduced-motion block that carries the loading marks: it follows the spinner's own rule, so the file's other
 * reduced-motion blocks stay out of the reading.
 */
const reducedMotion = (): string => {
  const from = indexCss.indexOf('@media (prefers-reduced-motion: reduce)', indexCss.indexOf('.page-loading-spinner {'));
  if (from < 0) return '';
  let depth = 0;
  for (let at = indexCss.indexOf('{', from); at < indexCss.length; at += 1) {
    if (indexCss[at] === '{') depth += 1;
    if (indexCss[at] === '}') {
      depth -= 1;
      if (depth === 0) return indexCss.slice(from, at + 1);
    }
  }
  return '';
};

describe('the frame\'s loading marks', () => {
  test('the strip is a two-pixel transparent track with a graphite runner that sweeps', () => {
    const strip = rule('.page-loading-strip');
    expect(strip).toContain('position: absolute');
    expect(strip).toContain('inset-inline: 0');
    expect(strip).toContain('top: 0');
    expect(strip).toContain('z-index: 20');
    expect(strip).toContain('height: 2px');
    expect(strip).toContain('border-radius: 0');
    expect(strip).toContain('background: transparent');
    expect(strip).toContain('pointer-events: none');
    expect(strip).toContain('animation: page-loading-strip-in 150ms ease-out');
    const runner = rule(".page-loading-strip [data-state='indeterminate']");
    expect(runner).toContain('width: 35%');
    expect(runner).toContain('border-radius: 9999px');
    expect(runner).toContain('background: color-mix(in srgb, var(--text) 70%, transparent)');
    expect(runner).toContain('opacity: 1');
    expect(runner).toContain('animation: page-loading-sweep 1.2s ease-in-out infinite');
  });

  test('a reader who asked for less motion gets one still bar instead of the sweep', () => {
    const reduced = reducedMotion();
    expect(reduced).toContain('.page-loading-strip { animation: none; }');
    expect(reduced).toMatch(
      /\.page-loading-strip \[data-state='indeterminate'\] \{[^}]*animation: none;[^}]*width: 100%;[^}]*transform: none;[^}]*background: color-mix\(in srgb, var\(--text\) 40%, transparent\);[^}]*\}/u,
    );
    expect(reduced).toContain('.page-loading-spinner { animation: none; }');
  });

  test('no hold dims the page: the strip is the only mark over the page the reader keeps', () => {
    expect(indexCss).not.toContain('data-waiting');
    expect(indexCss).not.toMatch(/\[data-testid='page'\][^{]*\{[^}]*opacity/u);
  });

  test('a cold open spins a 24 px ring at the optical centre of the work area', () => {
    const cold = rule('.page-loading-cold');
    expect(cold).toContain('display: flex');
    expect(cold).toContain('min-height: calc(100dvh - 11rem)');
    expect(cold).toContain('width: 100%');
    expect(cold).toContain('align-items: center');
    expect(cold).toContain('justify-content: center');
    expect(cold).toContain('padding-bottom: 3rem');
    const spinner = rule('.page-loading-spinner');
    expect(spinner).toContain('width: 24px');
    expect(spinner).toContain('height: 24px');
    expect(spinner).toContain('border: 2px solid var(--border)');
    expect(spinner).toContain('border-top-color: var(--text-secondary)');
    expect(spinner).toContain('border-radius: 50%');
    expect(spinner).toContain('animation: diagram-loader-turn 0.9s linear infinite');
  });
});
