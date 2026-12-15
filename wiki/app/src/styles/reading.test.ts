/**
 * The reading styles' wiring, checked in src: the entry stylesheet maps the
 * tokens by name for Tailwind v4, and the reading values are our own element rules
 * themed on the tokens (the typography plugin stays pinned for madarch-j0a and
 * contributes no rule to any element today). The text section draws the graph's
 * Markdown inside `.reading`, and a Markdown table stands in `.table-wrap`.
 * The measured pixel numbers are proven by the walk on the served fixture,
 * not here.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const indexCss = readFileSync(join(here, 'index.css'), 'utf8');
const tokensCss = readFileSync(join(here, 'tokens.css'), 'utf8');

describe('the entry stylesheet', () => {
  test('runs Tailwind v4; the typography plugin stays pinned though nothing wires its classes in', () => {
    expect(indexCss).toContain('@import "tailwindcss";');
    expect(indexCss).toContain('@plugin "@tailwindcss/typography";');
  });

  test('maps the tokens by name, so the tokens stay the values source', () => {
    expect(indexCss).toContain('@theme inline');
    for (const mapping of [
      '--color-page: var(--bg-page);',
      '--color-chrome: var(--bg-chrome);',
      '--color-ink: var(--text);',
      '--color-secondary: var(--text-secondary);',
      '--color-muted: var(--text-muted);',
      '--color-line: var(--border);',
      '--color-pill: var(--code-bg);',
      '--text-body: var(--fs-body);',
      '--text-title: var(--fs-h1);',
      '--text-small: var(--fs-small);',
    ]) {
      expect(indexCss).toContain(mapping);
    }
    // the breakpoints sit at the accepted widths
    expect(indexCss).toContain('--breakpoint-md: 700px;');
    expect(indexCss).toContain('--breakpoint-wide: 1150px;');
  });

  test('the tokens hold the agreed names the reading rules ride', () => {
    // The designer's one scale for the data screens (ALX-3062): a 14px body, a 15px prose size, one 13px code size.
    expect(tokensCss).toContain('--fs-body: 14px;');
    expect(tokensCss).toContain('--fs-prose: 15px;');
    expect(tokensCss).toContain('--fs-code: 13px;');
    expect(tokensCss).toContain('--leading: 1.45;');
    expect(tokensCss).toContain('--measure: 960px;');
    expect(tokensCss).toContain('--page-top: 16px;');
    expect(tokensCss).toContain('--crumb-gap: 8px;');
    expect(tokensCss).toContain('--fs-h1: var(--fs-title);');
    // The heading ladder and the prose lead the specification names (ALX-3062): the size and the line height of each.
    for (const token of ['--fs-title: 26px;', '--fs-h1-line: 1.2;', '--fs-h2: 17px;', '--fs-h2-line: 1.3;', '--fs-h3: 14px;', '--fs-h3-line: 1.35;', '--fs-prose-line: 1.6;', '--fs-code-line: 1.45;']) {
      expect(tokensCss).toContain(token);
    }
    for (const name of ['--bg-page', '--bg-chrome', '--text', '--text-secondary', '--code-bg', '--border', '--border-subtle', '--quote-border', '--selection']) {
      expect(tokensCss).toContain(name + ':');
      expect(tokensCss.split('@media (prefers-color-scheme: dark)').length).toBeGreaterThanOrEqual(2);
    }
  });

  test('the v4 palette, fonts, radii and five facets stay in the tokens', () => {
    for (const token of [
      '--font-serif: "Source Serif 4", Georgia, serif;',
      '--font-sans: "Geist", system-ui, -apple-system, "Segoe UI", Roboto,',
      '--font-mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas,',
      '--radius-control: 6px;', '--radius-pill: 4px;', '--radius-card: 8px;', '--radius-panel: 8px;',
      '--radius-page: 12px;', '--radius-full: 999px;',
      '--surface-ground: #EAE6E1;', '--surface-page: #FAF9F7;', '--surface-card: #FFFFFF;',
      '--surface-code: #F2EFEA;', '--text: #181614;', '--text-secondary: #4C4740;', '--text-muted: #6B655D;',
      '--surface-ground: #11100E;', '--surface-page: #181614;', '--surface-card: #211F1C;',
      '--surface-hover: #292622;', '--surface-active: #302C27;', '--surface-code: #131210;',
      '--text: #F5F2EC;', '--text-secondary: #BEB7AC;', '--text-muted: #968F84;',
      '--facet-arch: #1D5EDB;', '--facet-code: #0F7A52;', '--facet-proc: #6D3FD6;', '--facet-key: #9A5B0B;',
      '--facet-risk: #C53030;', '--facet-arch: #6CA8FF;', '--facet-code: #4FD19B;', '--facet-proc: #B59CFF;',
      '--facet-key: #E8BA6B;', '--facet-risk: #F28482;',
      ':root[data-theme="dark"] {',
    ]) {
      expect(tokensCss).toContain(token);
    }
  });

  test('the LikeC4 diagram takes its accent from the kit tokens', () => {
    const held = [...indexCss.matchAll(/\.dg-likec4-view\s*\{([^}]*)\}/gsu)].map((match) => match[1] ?? '').find((block) => block.includes('--colors-likec4-accent-5')) ?? '';
    for (const shade of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      expect(held).toContain(`--colors-likec4-accent-${String(shade)}: var(--`);
    }
    expect(held).toContain('--colors-likec4-accent-5: var(--surface-active);');
    expect(held).toContain('--likec4-palette-fill: var(--surface-active);');
    expect(held).toContain('--likec4-palette-stroke: var(--border);');
  });

  test('the reading rules carry the accepted selectors and the phone block', () => {
    for (const selector of ['main h1', 'main h2', 'main p', 'main ul,', 'main blockquote', 'main pre', 'main :not(pre) > code', 'main .table-wrap']) {
      expect(indexCss).toContain(selector);
    }
    expect(indexCss).toMatch(/@media \(max-width: 700px\)[\s\S]*min-width: 9em/);
  });

  test('the work area takes the screen width; prose keeps a reading measure, tables and diagrams do not', () => {
    expect(tokensCss).toContain('--work-max: 1920px;');
    expect(tokensCss).toContain('--prose: 74ch;');
    expect(indexCss).toContain('.reading :is(p, h1, h2, h3, h4, h5, h6, blockquote) {');
    expect(indexCss).toContain('max-inline-size: var(--prose);');
  });

  test('the work area is framed and its text measure is fluid, capped only on wide windows', () => {
    const workArea = indexCss.slice(indexCss.indexOf('.shell-document {'), indexCss.indexOf('}', indexCss.indexOf('.shell-document {')));
    const content = indexCss.slice(indexCss.indexOf('.shell-document > main,'), indexCss.indexOf('}', indexCss.indexOf('.shell-document > main,')));
    expect(workArea).toContain('width: 100%;');
    expect(workArea).toContain('min-block-size: 100%;');
    expect(workArea).toContain('padding: var(--page-top) 48px 2.5em;');
    expect(workArea).toContain('overflow-wrap: break-word;');
    expect(workArea).not.toContain('max-inline-size:');
    expect(workArea).not.toContain('margin-inline:');
    expect(workArea).not.toContain('border-radius:');
    expect(workArea).not.toContain('box-shadow:');
    expect(content).toContain('max-inline-size: var(--work-max);');
    expect(content).toContain('margin-inline: auto;');
    expect(indexCss).toMatch(/@media \(max-width: 900px\)[\s\S]*?padding-inline: 32px;/);
    expect(indexCss).toMatch(/@media \(max-width: 700px\)[\s\S]*?padding: var\(--page-top\) 20px 2.5em;/);
    const scroll = indexCss.slice(indexCss.indexOf('.shell-scroll {'), indexCss.indexOf('}', indexCss.indexOf('.shell-scroll {')));
    expect(scroll).toContain('background: var(--surface-page);');
    expect(scroll).toContain('border: 1px solid var(--border);');
    expect(scroll).toContain('border-radius: var(--radius-page);');
  });

  test('the paragraph gap is the research value, first paragraph above it keeps 0', () => {
    expect(indexCss).toMatch(/main p \{[\s\S]*?margin-block: 0 0\.95em;/s);
  });

  test('the lead: the document opening paragraph stands in the secondary colour, one step up', () => {
    expect(indexCss).toContain('.reading > p:first-child,\n.reading > h1:first-child + p {');
    const block = indexCss.slice(indexCss.indexOf('.reading > p:first-child,\n.reading > h1:first-child + p {'));
    expect(block).toContain('color: var(--text-secondary);');
    expect(block).toContain('font-size: 1em;');
  });

  test('the app fallback title hides when the document renders its own first heading', () => {
    expect(indexCss).toContain('.shell:has(.reading > h1:first-child) main > .app-title {');
  });

  test('the page h1 rides the title token', () => {
    expect(indexCss).toMatch(/\.reading > h1 \{[\s\S]*?font-size: var\(--fs-h1\);/s);
  });

  test('the heading ladder and the prose lead apply the tokens the specification names', () => {
    // Each level keeps its own size and line height, and prose keeps its own lead: a return to 40px or 1.25 fails here.
    const block = (selector: string) => indexCss.slice(indexCss.indexOf(selector), indexCss.indexOf('}', indexCss.indexOf(selector)));
    expect(block('.reading > h1 {')).toContain('line-height: var(--fs-h1-line);');
    expect(block('main h1 {')).toContain('font-size: var(--fs-h1);');
    expect(block('main h1 {')).toContain('line-height: var(--fs-h1-line);');
    expect(block('main h2 {')).toContain('font-size: var(--fs-h2);');
    expect(block('main h2 {')).toContain('line-height: var(--fs-h2-line);');
    expect(block('main h3 {')).toContain('font-size: var(--fs-h3);');
    expect(block('main h3 {')).toContain('line-height: var(--fs-h3-line);');
    expect(block('.reading {')).toContain('font-size: var(--fs-prose);');
    expect(block('.reading {')).toContain('line-height: var(--fs-prose-line);');
    expect(block('main :not(pre) > code {')).toContain('font-size: var(--fs-code);');
    expect(block('main pre {')).toContain('line-height: var(--fs-code-line);');
  });

  test('a long word wraps inside the column, never the page', () => {
    expect(indexCss).toMatch(/\.shell-document \{[\s\S]*overflow-wrap: break-word;/s);
  });

  test('home overview groups fill the text measure with a rounded hairline, no cards cast a shadow', () => {
    const group = indexCss.slice(indexCss.indexOf('.home-group {'), indexCss.indexOf('}', indexCss.indexOf('.home-group {')));
    expect(group).toContain('border: 1px solid var(--border-subtle);');
    expect(group).toContain('border-radius: var(--radius-card);');
    expect(group).not.toContain('box-shadow:');
    expect(indexCss).toContain('.shell-document > main,');
    expect(indexCss).toContain('max-inline-size: var(--work-max);');
  });

  test('home cards reset section heading margins and repository names stay whole where they fit', () => {
    expect(indexCss).toContain('.home-group > h2 {\n  margin-block-start: 0;');
    expect(indexCss).toContain('margin-block-end: 1.5rem;');
    expect(indexCss).toContain('.home-repository-name {\n  display: inline;\n  overflow-wrap: normal;');
  });

  test('home overview rows are not underlined by the document-link rule', () => {
    const row = indexCss.slice(indexCss.indexOf('.home-row {'), indexCss.indexOf('}', indexCss.indexOf('.home-row {')));
    expect(row).toContain('border-block-end: none;');
    expect(indexCss).toContain('.home-row:hover {');
    expect(indexCss).toContain('background: var(--surface-hover);');
    expect(indexCss).toContain('main a {');
    expect(indexCss).toContain('border-block-end: 1px solid var(--link-underline);');
  });

  test('Markdown and UI Kit tables scroll in their own wraps and wiki cells hold the 9em minimum on phones', () => {
    expect(indexCss).toMatch(/^main \.table-wrap,\s*\.ui-table-wrap\s*\{[^}]*\boverflow:\s*auto;/mu);
    expect(indexCss).toMatch(/@media \(max-width: 700px\)\s*\{\s*main \.table-wrap th,\s*main \.table-wrap td\s*\{[^}]*\bmin-width:\s*9em;/u);
  });

  test('a sticky-header wrap scrolls locally only when its table is wide', () => {
    expect(indexCss).toMatch(/^\.table-wrap\.table-wrap-sticky\s*\{\s*overflow: visible;\s*\}/mu);
    expect(indexCss).toMatch(/^\.table-wrap\.table-wrap-sticky\[data-wide\]\s*\{\s*max-block-size: 65dvh;\s*overflow: auto;\s*\}/mu);
  });
});
