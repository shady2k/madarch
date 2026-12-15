/**
 * v4 · Madarch control vocabulary: the primary plate, the secondary card, the 28px control heights, the strong input
 * outline, the five semantic badge facets and the neutral monospaced metadata badge. The tokens are the single source;
 * these checks keep the kit from drifting back to the old graphite-only shapes.
 */
import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Badge, type BadgeFacet } from './badge.js';
import { Button } from './button.js';
import { Input } from './input.js';
import { SegmentedChoice } from './segmented-choice.js';

const classOf = (markup: string): string => /class="([^"]*)"/u.exec(markup)?.[1] ?? '';

test('Button: primary is the ink plate, secondary is the raised card, both at 28px', () => {
  const primary = classOf(renderToStaticMarkup(<Button variant="default" size="default">Run</Button>));
  expect(primary).toContain('bg-[var(--action-bg)]');
  expect(primary).toContain('text-[var(--action-ink)]');
  expect(primary).toContain('font-semibold');
  expect(primary).toContain('h-7');
  expect(primary).toContain('focus-visible:ring-2');
  expect(primary).toContain('disabled:opacity-50');

  const secondary = classOf(renderToStaticMarkup(<Button variant="outline" size="default">Open</Button>));
  expect(secondary).toContain('bg-[var(--surface-card)]');
  expect(secondary).toContain('border-[var(--border-strong)]');
  expect(secondary).toContain('h-7');
});

test('Button: icon controls are 28px and the mini icon is 24px', () => {
  expect(classOf(renderToStaticMarkup(<Button variant="ghost" size="icon" aria-label="Search" />))).toContain('size-7');
  expect(classOf(renderToStaticMarkup(<Button variant="ghost" size="icon-sm" aria-label="Next" />))).toContain('size-6');
});

test('Input: 32px page control, strong outline, muted placeholder and a focus ring; the shell search is 34px with the card radius', () => {
  const field = classOf(renderToStaticMarkup(<Input aria-label="Name" placeholder="Search" />));
  expect(field).toContain('h-[var(--control-page)]');
  expect(field).toContain('rounded-[var(--radius-control)]');
  expect(field).toContain('border-[var(--border-strong)]');
  expect(field).toContain('placeholder:text-muted');
  expect(field).toContain('focus-visible:ring-2');

  const search = classOf(renderToStaticMarkup(<Input shellSearch aria-label="Search" />));
  expect(search).toContain('shell-search-input');
  expect(search).toContain('h-[34px]');
  expect(search).toContain('rounded-[var(--radius-card)]');
});

test('Badge: five semantic facets paint soft tint, line and hue; neutral is monospaced; outline and solid stay', () => {
  const facets: readonly BadgeFacet[] = ['arch', 'code', 'proc', 'key', 'risk'];
  for (const facet of facets) {
    const badge = classOf(renderToStaticMarkup(<Badge variant={facet}>{facet}</Badge>));
    expect(badge).toContain(`bg-[var(--facet-${facet}-soft)]`);
    expect(badge).toContain(`border-[var(--facet-${facet}-line)]`);
    expect(badge).toContain(`text-[var(--facet-${facet})]`);
  }
  expect(classOf(renderToStaticMarkup(<Badge variant="neutral">entity:orders</Badge>))).toContain('font-mono');
  expect(classOf(renderToStaticMarkup(<Badge variant="outline">Outline</Badge>))).toContain('border-line');
  expect(classOf(renderToStaticMarkup(<Badge variant="solid">Solid</Badge>))).toContain('bg-ink');
});

test('SegmentedChoice: a surface-code plate with the active segment on surface-active', () => {
  const markup = renderToStaticMarkup(
    <SegmentedChoice
      label="View"
      testId="view"
      value="graph"
      options={[{ value: 'graph', label: 'Graph', testId: 'graph' }, { value: 'table', label: 'Table', testId: 'table' }]}
      onChange={() => undefined}
    />,
  );
  const plate = /<div[^>]*role="radiogroup"[^>]*class="([^"]*)"/u.exec(markup)?.[1] ?? '';
  expect(plate).toContain('dg-seg-options');
  expect(plate).toContain('bg-[var(--surface-code)]');
  expect(plate).toContain('border-[var(--border-strong)]');
  expect(markup).toContain('data-[state=on]:bg-[var(--surface-active)]');
});
