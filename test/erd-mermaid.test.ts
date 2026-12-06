/**
 * The ERD projection as Mermaid's own text (ALX-2962): the same tables, columns, keys and foreign keys the archify page
 * draws, written as an `erDiagram` Mermaid renders. The syntax is Mermaid's, so what it may hold is checked as text:
 * entity tokens are the projection's stable ids with the table's name as the label, a declared type's spaces become the
 * separator the grammar keeps, and the words the grammar cannot hold are replaced by a comment carrying them exactly.
 */
import { expect, test } from 'bun:test';
import { erdOf } from '../src/render/erd.js';
import { erdMermaid } from '../src/render/erd-mermaid.js';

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

test('a table is a box with its typed columns, their keys, and its name as the label', () => {
  const picture = erdOf([
    box('app', 'app'), box('items', 'items'), box('orders', 'orders'),
    field('i1', 'id', 'items', { type: 'bigint', nullable: false, primaryKey: true, position: 0 }),
    field('i2', 'order_id', 'items', { type: 'bigint', nullable: false, position: 1 }),
    field('o1', 'id', 'orders', { type: 'bigint', nullable: false, primaryKey: true, unique: true, position: 0 }),
  ], { title: 'App', lang: 'en', base: '/products/example', subject: 'app' });
  const source = erdMermaid({ entities: picture.document.entities, relationships: picture.document.relationships });
  expect(source.startsWith('erDiagram\n')).toBe(true);
  // Mermaid keeps two tables of one name apart by the entity token, and shows the projection's own name.
  const items = picture.document.entities.find(row => row.label === 'items')!;
  expect(source).toContain(`  ${items.id} [ "items" ] {`);
  // The row names the type Mermaid can spell; the declaration as the graph holds it stands beside it.
  expect(source).toContain('    bigint id PK "bigint NOT NULL"');
  expect(source).toContain('    bigint order_id "bigint NOT NULL"');
  expect(source).toContain('    bigint id PK,UK "bigint NOT NULL"');
  // A table with no columns is still a box a reader can open.
  expect(source).toContain(`[ "app" ] {\n  }`);
});

test('a foreign key is one relation between its two tables, with the cardinals the projection knows', () => {
  const picture = erdOf([
    box('items', 'items'), box('orders', 'orders'),
    field('i1', 'order_id', 'items', { type: 'bigint', nullable: false, position: 0 }),
    field('o1', 'id', 'orders', { type: 'bigint', nullable: false, primaryKey: true, position: 0 }),
    link('e1', 'items_order_id_fkey', 'i1', 'o1', 0),
  ], { title: 'App', lang: 'en', base: '', subject: 'items' });
  const source = erdMermaid({ entities: picture.document.entities, relationships: picture.document.relationships });
  const tokens = new Map(picture.document.entities.map(row => [row.label, row.id]));
  // A nullable column makes the referencing end optional; the target is exactly one.
  expect(source).toContain(`  ${tokens.get('items')} }o--|| ${tokens.get('orders')} : "items_order_id_fkey"`);
});

test('text the grammar cannot hold keeps its exact words beside the row, and a quote never ends a label', () => {
  const picture = erdOf([
    box('odd', 'odd "table"'),
    field('f1', '列 名', 'odd', { type: 'character varying(255)', position: 0 }),
  ], { title: 'Odd', lang: 'en', base: '', subject: 'odd' });
  const source = erdMermaid({ entities: picture.document.entities, relationships: picture.document.relationships });
  expect(source).toContain(`[ "odd 'table'" ]`);
  // A Unicode column name is a word of its own; the type's space becomes the separator, and the comment keeps the type.
  expect(source).toContain('    character 列_名 "列 名 · character varying(255)"');
});

test('an empty projection is the bare header the caller answers as an empty picture', () => {
  expect(erdMermaid({ entities: [], relationships: [] })).toBe('erDiagram\n');
});

test('the source is the same bytes for the same projection, whatever order the edges arrived in', () => {
  const rows = [
    box('items', 'items'), box('orders', 'orders'),
    field('i1', 'order_id', 'items', { type: 'bigint', nullable: false, position: 0 }),
    field('o1', 'id', 'orders', { type: 'bigint', nullable: false, primaryKey: true, position: 0 }),
  ];
  const edge = link('e1', 'items_order_id_fkey', 'i1', 'o1', 0);
  const one = erdOf([...rows, edge], { title: 'App', lang: 'en', base: '', subject: 'items' });
  const two = erdOf([edge, ...rows.slice().reverse()], { title: 'App', lang: 'en', base: '', subject: 'items' });
  expect(erdMermaid({ entities: two.document.entities, relationships: two.document.relationships }))
    .toBe(erdMermaid({ entities: one.document.entities, relationships: one.document.relationships }));
});
