import { expect, test } from 'bun:test';
import { archifyFrame, renderArchify } from '../src/render/diagram.js';
import { erdOf } from '../src/render/erd.js';

const entity = (id: string, name: string, fields: Record<string, unknown> = {}) => ({
  id, name, label: name, kind: 'example.record', ...fields,
});
const box = (id: string, name: string) => ({ node: { rowType: 'BOX', entity: entity(id, name) } });
const field = (id: string, name: string, ownerId: string, fields: Record<string, unknown>) => ({
  node: { rowType: 'FIELD', ownerId, entity: entity(id, name, fields) },
});
const link = (edgeId: string, discriminator: string, fromId: string, toId: string, position: number) => ({
  node: { rowType: 'LINK', edgeId, discriminator, fromId, toId, position, label: discriminator },
});

test('the upstream ERD model keeps typed attributes and whole constraints by graph identity', async () => {
  const picture = erdOf([
    box('one', 'same'), box('two', 'same'), box('alone', 'isolated'),
    field('a2', 'part_b', 'one', { type: 'text', nullable: false, primaryKey: true, position: 2 }),
    field('a1', 'part_a', 'one', { type: 'uuid', nullable: false, primaryKey: true, position: 1 }),
    field('b1', 'part_a', 'two', { type: 'uuid' }),
    field('b2', 'part_b.with.dot', 'two', { type: 'text', unique: true }),
    link('e2', 'composite', 'a2', 'b2', 1), link('e1', 'composite', 'a1', 'b1', 0),
    link('e3', 'parallel', 'a1', 'b2', 0), link('e4', 'self', 'b1', 'b2', 0),
  ], { title: 'Database', lang: 'en', base: '/products/example', subject: 'two' });
  const { document, constraints } = picture;
  expect(document.entities).toHaveLength(3);
  const first = document.entities.find(row => row.attributes.length === 2 && row.attributes[0]?.type === 'uuid NOT NULL')!;
  expect(first.attributes).toEqual([
    { name: 'part_a', type: 'uuid NOT NULL', key: ['pk'] },
    { name: 'part_b', type: 'text NOT NULL', key: ['pk'] },
  ]);
  expect(new Set(document.entities.map(row => row.id)).size).toBe(3);
  expect(document.relationships.map(row => [row.label, row.fromCardinality, row.toOptional])).toEqual([
    ['composite', 'one', false], ['parallel', 'many', false],
  ]);
  expect(document.cards).toHaveLength(1);
  expect(constraints.find(row => row.label === 'composite')?.pairs.map(pair => pair.from.name)).toEqual(['part_a', 'part_b']);
  expect(constraints.find(row => row.label === 'parallel')?.pairs[0]?.to.name).toBe('part_b.with.dot');
  expect(picture.cardLinks[0]).toContain('/products/example/e/example.record/two?diagramLink=fk_');
  const html = await renderArchify(document, undefined);
  expect(html).toContain('data-erd-ui="cards"');
  expect(html).toContain('uuid NOT NULL');
  expect(html).toContain('same.part_a → same.part_b.with.dot');
});

test('a model larger than the Archify grid retains every entity in one input', () => {
  const size = 170;
  const rows = Array.from({ length: size }, (_, index) => box(String(index), `table ${index}`));
  const picture = erdOf(rows, { title: 'Large schema', lang: 'en', base: '', subject: 'database' });
  expect(picture.document.entities).toHaveLength(size);
  expect(picture.document.entities.every(entity => 'pos' in entity)).toBe(true);
  expect(new Set(picture.document.entities.map(entity => JSON.stringify('pos' in entity ? entity.pos : []))).size).toBe(size);
});

test('Archify draws three parallel constraints on a one-column target with wide Unicode SQL identifiers', async () => {
  const name = '列'.repeat(20);
  const type = '型'.repeat(20);
  const picture = erdOf([
    box('source', 'items'), box('target', 'orders'),
    field('to', name, 'target', { type }),
    ...[1, 2, 3].flatMap(index => [
      field(`from-${index}`, `order_${index}`, 'source', { type, nullable: false }),
      link(`edge-${index}`, `fk_${index}`, `from-${index}`, 'to', 0),
    ]),
  ], { title: 'Dense schema', lang: 'en', base: '', subject: 'source' });
  expect(picture.constraints).toHaveLength(3);
  const html = await renderArchify(picture.document, undefined);
  expect(html).toContain(name);
  expect(html).toContain(type);
  expect(html.match(/<path [^>]+data-er-ends=/gu)).toHaveLength(3);
});

test('parallel foreign keys between tables produce readable labels and preserve their links', async () => {
  const picture = erdOf([
    box('items-local', 'items'), box('items-remote', 'items'), box('orders', 'orders'),
    field('item-id', 'id', 'items-local', { type: 'bigint', primaryKey: true, nullable: false }),
    field('order-id', 'order_id', 'items-local', { type: 'bigint', nullable: false }),
    field('qty', 'qty', 'items-local', { type: 'integer' }),
    field('remote-id', 'id', 'items-remote', { type: 'bigint' }),
    field('id', 'id', 'orders', { type: 'bigint', primaryKey: true, nullable: false }),
    field('note', 'note', 'orders', { type: 'text', nullable: true }),
    link('one', 'items_order_id_fkey', 'order-id', 'id', 0),
    link('two-a', 'pair', 'order-id', 'id', 0), link('two-b', 'pair', 'qty', 'note', 1),
    link('three', 'second', 'order-id', 'id', 0), link('four', 'third', 'order-id', 'id', 0),
    link('five', 'outside', 'note', 'remote-id', 0),
  ], { title: 'orders', lang: 'en', base: '/products/example', subject: 'orders' });
  const html = archifyFrame(await renderArchify(picture.document, undefined), picture);
  expect(html.match(/<path [^>]+data-er-ends=/gu)).toHaveLength(5);
  for (const { label } of picture.document.relationships) expect(html).toContain(`>${label}</text>`);
  expect(picture.constraints.map(({ label, pairs }) => [label, pairs.map(({ from, to }) => [from.name, to.name])])).toEqual([
    ['items_order_id_fkey', [['order_id', 'id']]],
    ['outside', [['note', 'id']]],
    ['pair', [['order_id', 'id'], ['qty', 'note']]],
    ['second', [['order_id', 'id']]],
    ['third', [['order_id', 'id']]],
  ]);
  expect(Object.values(picture.links).sort()).toEqual([
    '/products/example/e/example.record/items-local',
    '/products/example/e/example.record/items-remote',
    '/products/example/e/example.record/orders',
  ]);
});

test('ERD frame geometry stays put when the viewer chrome toggles its stage rail', () => {
  const html = archifyFrame('<html><body></body></html>', { links: {}, fields: {} });
  // The frame's height message is the page container's bottom. The rail's own compact spacing changes the page's cards,
  // so the override must be more specific than the rail rule and live inside the same compact viewport query.
  expect(html).toContain('@media (min-width: 768px) and (max-height: 920px)');
  expect(html).toContain('html[data-madarch-erd-frame][data-nav-stage-rail="true"] body { padding-block: 0; }');
  expect(html).toContain('html[data-madarch-erd-frame][data-nav-stage-rail="true"] .cards { margin-top: 0.75rem; }');
  // «На весь экран» draws the page at the dialog's height, not the compact in-page frame height.
  expect(html).toContain('html[data-madarch-erd-frame][data-present="true"] .container .diagram-container { height: auto; min-height: 0; }');
  // A phone wraps the bar into more than one row: the frame docks it under the drawing instead of over it, and the
  // desktop rule and the full-screen stage keep the bar where they put it (madarch-47vw.53).
  expect(html).toContain('@media (max-width: 720px)');
  expect(html).toContain('html[data-madarch-erd-frame]:not([data-present="true"]) .diagram-nav {\n        position: static;');
  expect(html).toContain('html[data-madarch-erd-frame]:not([data-present="true"]) .container .diagram-container > svg {');
});

test('filtering isolated entities keeps self-references, their citations and their qualified names', () => {
  const picture = erdOf([
    box('single', 'context'), box('other', 'isolated'),
    field('root', 'id', 'single', {}), field('parent', 'parent', 'single', {}),
    link('self', 'ancestor', 'parent', 'root', 0),
  ], { title: 'Relationship diagram', lang: 'ru', base: '', subject: 'single', hideIsolated: true });
  expect(picture.isolatedCount).toBe(1);
  expect(picture.singleIsolated).toBe(false);
  expect(picture.document.entities.map(entity => entity.label)).toEqual(['context']);
  expect(picture.document.cards[0]?.items).toEqual(['context.parent → context.id']);
  expect(picture.constraints).toHaveLength(1);
  expect(picture.document.meta.locale).toBe('ru');
});

test('an originally isolated single entity stays identified when the filter removes it', () => {
  const picture = erdOf([box('single', 'context')], {
    title: 'Relationship diagram', lang: 'en', base: '', subject: 'single', hideIsolated: true,
  });
  expect(picture.document.entities).toHaveLength(0);
  expect(picture.singleIsolated).toBe(true);
});
