/**
 * The master-detail page's measured values (ALX-3088): the layout's own rules carry the accepted numbers — one panel of
 * filters stuck to the top of the page, a 240 px list of groups under it, the content in a column that may give way, and
 * rows of 30 px in the list and 40 px for a kind. The rules state the breakpoints the page moves at (1180 px for the
 * split, 640 px for a phone's search) and the one thing that keeps a page from scrolling sideways: no column is wider than
 * the space it is given.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const indexCss = readFileSync(join(here, 'index.css'), 'utf8');

/**
 * One rule's body, by the last line of its selector list: the stylesheet's own text is read without a parser, so a comment
 * above a rule and the media query a rule stands in are taken off before the selector is matched.
 */
const rule = (selector: string): string => {
  const text = indexCss.replace(/\/\*[\s\S]*?\*\//gu, '');
  for (const held of text.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const names = (held[1] ?? '').split(',').map((one) => (one.trim().split('\n').pop() ?? '').trim());
    if (names.includes(selector)) return held[2] ?? '';
  }
  return '';
};

describe('the master-detail layout', () => {
  test('one panel of filters sticks to the top of the page, with the acceptance\'s gap and a 32 px control', () => {
    expect(rule('.master-detail-filters')).toContain('position: sticky');
    expect(rule('.master-detail-filters')).toContain('top: 0');
    const panel = rule('.master-detail-panel');
    expect(panel).toContain('display: flex');
    expect(panel).toContain('flex-wrap: wrap');
    expect(panel).toContain('align-items: center');
    expect(panel).toContain('gap: 8px');
    expect(rule('.master-detail-panel .ui-input')).toContain('height: 32px');
    // The records-only switch is a control of the panel like the others, with its own ground and small type (ALX-3096).
    expect(indexCss).toMatch(/\.master-detail-panel \.ui-toggle \{[^}]*padding-inline: 12px[^}]*font-size: var\(--fs-small\)/u);
  });

  test('the groups stand in 240 px beside a content column that may give way, 20 px apart', () => {
    expect(indexCss).toContain('@media (min-width: 1180px)');
    expect(indexCss).toContain('grid-template-columns: 240px minmax(0, 1fr)');
    expect(indexCss).toContain('gap: 20px');
    expect(rule('.master-detail-body')).toContain('min-width: 0');
    expect(rule('.master-detail-content')).toContain('min-width: 0');
    // Below the split the list steps aside and the page's own choice in the panel takes its place.
    expect(rule('.master-detail-groups')).toContain('display: none');
    expect(indexCss).toContain('[data-testid="catalogue-area"] { display: none; }');
  });

  test('the list stands under the panel\'s measured height, wraps included, and its rows are 30 px of 13 px words', () => {
    expect(indexCss).toContain('top: var(--master-detail-panel, 48px)');
    expect(indexCss).toContain('--master-detail-panel');
    const item = rule('.master-detail-item');
    expect(item).toContain('height: 30px');
    expect(item).toContain('font-size: 13px');
  });

  test('a kind stands as a 40 px row whose description is one line', () => {
    expect(rule('[data-testid="catalogue-kind"] > td')).toContain('height: 40px');
    expect(indexCss).toContain('[data-testid="catalogue-kinds"] [data-column="name"] { width: 220px; }');
    expect(indexCss).toContain('[data-testid="catalogue-kinds"] [data-column="description"] { max-width: 0; }');
    const description = rule('[data-testid="catalogue-kinds"] [data-column="description"] > *');
    expect(description).toContain('text-overflow: ellipsis');
    expect(description).toContain('white-space: nowrap');
  });

  test('a phone\'s search takes a row of its own', () => {
    expect(indexCss).toContain('@media (max-width: 639px)');
    expect(rule('[data-testid="catalogue-search"]')).toContain('flex: 1 1 240px');
    expect(indexCss).toMatch(/@media \(max-width: 639px\)[\s\S]*?flex-basis: 100%/u);
    // A phone's row stacks its parts, so a full description and the state stand without a sideways scroll.
    const phone = indexCss.slice(indexCss.indexOf('@media (max-width: 639px) {\n  [data-testid="catalogue-kinds"] thead'));
    expect(phone).toContain('[data-testid="catalogue-kind"] > td[data-column="description"]');
    expect(phone).toContain('grid-template-columns: auto minmax(0, 1fr) auto');
    expect(phone).toContain('white-space: normal');
  });

  test('a phone gives the description the width of the screen, and the details stand in the stacked flow', () => {
    // The desktop's `max-width: 0` trick keeps an ellipsis in an auto-laid table; a stacked row gives it up, or the words
    // of a description fall one per line (ALX-3097).
    const phone = indexCss.slice(indexCss.indexOf('\n@media (max-width: 639px) {\n  [data-testid="catalogue-kinds"] thead'));
    expect(phone).toContain('[data-testid="catalogue-kinds"] [data-column="description"] { max-width: none; }');
    expect(phone).toContain('[data-testid="catalogue-kinds"],\n  [data-testid="catalogue-kinds"] tbody { display: block; }');
    expect(phone).toContain('[data-testid="catalogue-kind-details"] { display: block; }');
  });

  test('a kind\'s row centres its cells, and the state column fits its two badges', () => {
    expect(rule('[data-testid="catalogue-kind"] > td')).toContain('vertical-align: middle');
    const state = rule('[data-testid="catalogue-kinds"] [data-column="state"]');
    expect(state).toContain('white-space: nowrap');
    expect(state).not.toContain('width: 110px');
  });

  test('the stripe counts kinds, never the details rows that stand under them', () => {
    expect(indexCss).toContain('main [data-testid="catalogue-kinds"] tbody tr { background: transparent; }');
    expect(indexCss).toContain('main [data-testid="catalogue-kinds"] tbody tr[data-stripe="1"] { background: var(--surface-zebra); }');
  });
});
