import { expect, test } from 'bun:test';
import { conceptIdOf, declarationsOf } from '../scripts/check-concept-ids.js';

test('a kind file that writes its order first still declares its concept id', () => {
  // Four kinds of the storage area write `order:` before their id, and the check missed every one of them (ALX-3995).
  expect(conceptIdOf('order: 3\nid: local.column\npurpose: structure\n')).toEqual({ id: 'local.column', line: 2 });
});

test('a kind file whose id stands first is read with its line', () => {
  expect(conceptIdOf('id: local.table\npurpose: structure\n')).toEqual({ id: 'local.table', line: 1 });
});

test('a comment and a blank line before the id are not the top level ending', () => {
  expect(conceptIdOf('# A column.\n\norder: 3\nid: local.column\n')).toEqual({ id: 'local.column', line: 4 });
});

test('an id nested under a key that opens a block is no concept id', () => {
  // A template page's id stands under `template:`, and it names the page: the file declares no concept of its own.
  expect(conceptIdOf('template:\n  id: tables\n  title: Tables\n')).toBeUndefined();
});

test('an id under a list item is no concept id', () => {
  expect(conceptIdOf('fields:\n  - id: local.column\n')).toBeUndefined();
});

test('a top-level scalar written before the id does not hide it', () => {
  expect(conceptIdOf('purpose: structure\nid: local.column\n')).toEqual({ id: 'local.column', line: 2 });
});

test('a file that opens a block and writes no id declares no concept', () => {
  expect(conceptIdOf('catalog:\n  attributes: []\n')).toBeUndefined();
});

test('the declarations of a starter set name the file and the line of every kind', () => {
  const declarations = declarationsOf({
    'data/storage/code.column.yaml': 'order: 3\nid: local.column\n',
    'work/coordination/question.yaml': 'id: local.question\n',
    'templates/extracted-glossary/page.yaml': 'template:\n  id: terms\n',
    'catalog.yaml': 'catalog:\n  attributes: []\n',
  });
  expect(declarations).toEqual([
    { file: 'catalog/data/storage/code.column.yaml', line: 2, id: 'local.column' },
    { file: 'catalog/work/coordination/question.yaml', line: 1, id: 'local.question' },
  ]);
});
