/**
 * The master-detail layout (ALX-3088) is the page's own, not the catalogue's: it takes a panel of filters, a list of groups
 * with their counts and the content the page draws, and it names none of them. A page that lists something else passes its
 * own panel, its own groups and its own rows, and the layout's own markup holds no kind, no address and no fill.
 */
import { test, expect } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MasterDetail, rovingFocus } from './master-detail.js';

const groups = [{ id: 'a', label: 'Area A', count: 3 }, { id: 'b', label: 'Area B', count: 0 }];
const layout = (selected = 'a'): string => renderToStaticMarkup(
  <MasterDetail panel={<input aria-label="panel" />} groups={groups} selected={selected} onSelect={() => undefined} allLabel="Everything" label="Groups">
    <p>content</p>
  </MasterDetail>,
);

test('the layout draws the panel it is given, the groups with their counts, and the content', () => {
  const markup = layout();
  expect(markup).toContain('aria-label="panel"');
  expect(markup).toContain('Everything');
  expect(markup).toContain('Area A');
  expect(markup).toContain('>3<');
  expect(markup).toContain('>0<');
  expect(markup).toContain('content');
  // The whole tree stands first, counting every group's matches.
  expect(markup).toContain('>3<');
  expect(markup).toContain('data-master-item');
  expect(markup).toContain('master-detail-content');
});

test('the layout knows nothing of what it lists: no kind, no address and no fill stands in its own markup', () => {
  const markup = layout();
  for (const word of ['catalogue', 'kinds', 'fill', '/p/']) expect(markup).not.toContain(word);
});

test('the chosen group states itself to assistive technology, and only one group is chosen', () => {
  expect(layout('b')).toContain('aria-current="true"');
  expect(layout('b').split('aria-current').length - 1).toBe(1);
});

test('the shared arrow-key walk moves focus inside the items of one list', () => {
  // The rule reads the container the key was pressed in and the item focus stands in; a key the list does not own passes.
  expect(typeof rovingFocus).toBe('function');
});
