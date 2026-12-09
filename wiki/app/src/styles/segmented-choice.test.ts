/**
 * The segmented choice's rules (ALX-3062, ALX-3404): the group takes the row's control height and wraps its segments onto
 * more rows instead of widening the page — eleven role names on one row overflowed «Настройки продукта» at 1425 px and the
 * page scrolled sideways. A toolbar that names a control height of its own states it once, through `--dg-seg-control`, so
 * the compact control of a file's head and the page control of a diagram's toolbar keep their own height.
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

describe('the segmented choice', () => {
  test('the group wraps its segments instead of widening the page', () => {
    const options = rule('.dg-seg-options');
    expect(options).toContain('display: flex');
    expect(options).toContain('flex-wrap: wrap');
    expect(options).toContain('max-width: 100%');
    expect(options).toContain('--dg-seg-control: var(--control-card)');
    expect(options).toContain('min-height: var(--dg-seg-control)');
    // No fixed height: a group that wraps needs the room of its rows.
    expect(options).not.toMatch(/(?:^|;)\s*height:/u);
    // A segment keeps the control height its group names, one row or three.
    expect(rule('.dg-seg-options > button')).toContain('min-height: calc(var(--dg-seg-control) - 6px)');
  });

  test('a toolbar states its own control height through the one variable', () => {
    expect(rule('.diagram-toolbar .dg-seg-options')).toContain('--dg-seg-control: var(--control-page)');
    expect(rule('.file-text-head .dg-seg-options')).toContain('--dg-seg-control: var(--control-compact)');
  });
});
