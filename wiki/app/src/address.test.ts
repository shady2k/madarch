/** The app's addresses (decision 0036, section 7): `/`, `/e/<kind>/<id>` and `/p/<template>`, under a products home too. */
import { expect, test } from 'bun:test';
import { entityHref } from './components/connection.js';
import { basePathOf } from './client.js';
import { catalogueChoiceOf, entityAddress, entityJournalAddress, parseAddress, routeOf, withCatalogueSlice } from './address.js';

test('a products home keeps the base out of the page address', () => {
  expect(basePathOf('/products/shop/e/k/1')).toBe('/products/shop');
  expect(basePathOf('/e/k/1')).toBe('');
  expect(parseAddress('/products/shop/e/k/1', '', '/products/shop').page).toEqual({ kind: 'k', id: '1', params: {} });
  expect(parseAddress('/products/shop/', '', '/products/shop').home).toBe(true);
});

test('the root is the home, and a name with a slash in it stays one name', () => {
  expect(parseAddress('/', '', '').home).toBe(true);
  const one = parseAddress(`/e/${encodeURIComponent('a.b')}/${encodeURIComponent('x/y')}`, '', '');
  expect(one.page.kind).toBe('a.b');
  expect(one.page.id).toBe('x/y');
  expect(entityAddress('a.b', 'x/y')).toBe('/e/a.b/x%2Fy');
});

test('a template bound to no entity is its own address, and its query parameters bind variables', () => {
  const page = parseAddress('/p/run', '?run=7&lang=ru&role=analyst', '');
  expect(page.page.template).toBe('run');
  expect(page.page.params).toEqual({ run: '7' });
  expect(page.page.lang).toBe('ru');
  expect(page.page.role).toBe('analyst');
  expect(page.unknown).toBe(false);
});

test('the old fill address is no page of the app any more', () => {
  const section = parseAddress('/p/fill', '', '');
  expect(section.frame).toBeNull();
  expect(section.page.template).toBe('fill');
});

test('a product template answers at its own name, and the kit stays a frame page', () => {
  const catalogue = parseAddress('/p/catalogue', '', '');
  expect(catalogue.frame).toBeNull();
  expect(catalogue.page.template).toBe('catalogue');
  expect(parseAddress('/p/kit', '', '').frame).toBe('kit');
});

test('a path that is no page of the app says so', () => {
  expect(parseAddress('/nothing/here', '', '').unknown).toBe(true);
});

test('an entity the graph answered is addressed by its kind and id', () => {
  expect(entityHref({ kind: 'a.b', id: '1' })).toBe('/e/a.b/1');
  expect(entityHref({ label: 'no id' })).toBeUndefined();
});

test('a search shared as ?q= searches the same words as ?text= (madarch-64o5.83)', () => {
  const shared = parseAddress('/p/search', '?q=fill', '');
  expect(shared.page.template).toBe('search');
  expect(shared.page.params?.['text']).toBe('fill');
  const named = parseAddress('/p/search', '?text=fill', '');
  expect(named.page.params?.['text']).toBe('fill');
  // Another template keeps its own parameters untouched.
  expect(parseAddress('/p/run', '?q=fill', '').page.params?.['q']).toBe('fill');
});


test('a source address binds the current source template and preserves its line variable', () => {
  expect(parseAddress('/products/shop/src', '?repo=core&path=src%2Fx.ts&line=12', '/products/shop')).toMatchObject({
    page: { template: 'source', params: { repo: 'core', path: 'src/x.ts', line: '12' } }, unknown: false, frame: null,
  });
});

test('the journal view binds an explicit empty run without selecting the latest', () => {
  expect(entityJournalAddress('demo.page', 'its/id', '')).toBe('/e/demo.page/its%2Fid?view=journal&run=');
  const { page } = parseAddress('/products/demo/e/demo.page/its%2Fid', '?view=journal&run=&lang=ru', '/products/demo');
  expect(page).toMatchObject({ id: 'its/id', view: 'journal', lang: 'ru', params: { run: '' } });
});

test('a page is composed for its route, never for the catalogue\'s own slice (ALX-3122, ALX-3148)', () => {
  // The catalogue's slice is the page's state: written into the address, and no part of what the page is asked.
  expect(routeOf('/p/catalogue')).toBe('/p/catalogue');
  expect(routeOf('/p/catalogue?q=As&area=code&taken=in&fill=plugins&records=1')).toBe('/p/catalogue');
  // The selection mode and the kinds it names are the page's own state too: a press on a checkbox is no page load.
  expect(routeOf('/p/catalogue?select=1&kinds=demo.alpha&q=As')).toBe('/p/catalogue');
  // A parameter another page's template declares, a run's id and a reader's own two are part of its route.
  expect(routeOf('/p/run?run=7')).toBe('/p/run?run=7');
  expect(routeOf('/p/search?text=fill')).toBe('/p/search?text=fill');
  expect(routeOf('/p/logs?q=fill&level=error')).toBe('/p/logs?q=fill&level=error');
  expect(routeOf(`/e/a.b/1?view=journal&run=x`)).toBe('/e/a.b/1?view=journal&run=x');
});

test('a filter press writes over the address in front, keeping the path and every parameter the slice does not own (ALX-3122)', () => {
  // The catalogue's selection mode is a slice of the page: a press keeps its path, and its route does not move.
  expect(withCatalogueSlice('/p/catalogue?select=1', { select: true, q: 'A' })).toBe('/p/catalogue?select=1&q=A');
  expect(routeOf('/p/catalogue?select=1')).toBe(routeOf('/p/catalogue?select=1&q=A'));
  // A reader's own parameters stay: a filter is no reason to drop the language of the page a reader stands on.
  expect(withCatalogueSlice('/p/catalogue?lang=ru&role=analyst', { q: 'A' })).toBe('/p/catalogue?lang=ru&role=analyst&q=A');
  // The slice's own parameters are replaced, never doubled.
  expect(withCatalogueSlice('/p/catalogue?q=old&area=code&kinds=demo.alpha', { q: 'new' })).toBe('/p/catalogue?q=new');
  expect(routeOf('/p/catalogue?lang=ru&q=A')).toBe('/p/catalogue?lang=ru');
});

test('the catalogue\'s selection mode and the kinds it names are read from the address (ALX-3148, item 2)', () => {
  // A deep link names the mode and the kinds it checks; the frame hands them to the page's composition, and the page keeps
  // its own state afterwards, so the address is where a Back, a reload and a press of the reader's are read from.
  expect(catalogueChoiceOf('?select=1&kinds=demo.beta,demo.alpha')).toEqual({ select: true, kinds: ['demo.alpha', 'demo.beta'] });
  expect(catalogueChoiceOf('select=1')).toEqual({ select: true, kinds: [] });
  expect(catalogueChoiceOf('?kinds=demo.alpha')).toEqual({ select: false, kinds: ['demo.alpha'] });
  expect(catalogueChoiceOf('?select=1&kinds=')).toEqual({ select: true, kinds: [] });
  expect(catalogueChoiceOf('')).toEqual({ select: false, kinds: [] });
});
