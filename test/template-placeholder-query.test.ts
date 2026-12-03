/**
 * The template validator's refusal of a placeholder query (ALX-2610, flow C): a section whose query asks the graph for
 * nothing but a type name is the shape that used to satisfy the reader of a section that draws no data. The refusal names
 * the file, the line and the section, an alias of `__typename` is the same field, and `__typename` beside a real
 * selection stays a genuine ask.
 */
import { expect, test } from 'bun:test';
import { readTemplate, type TemplateFile } from '../src/page-contract/index.js';
import { checkProductTemplates } from '../src/graph/template-check.js';

const HEAD = 'template: probe\nsections:\n  - id: tables\n    component: text\n';

function fileOf(body: string, name = 'probe'): TemplateFile {
  const read = readTemplate(body, { name });
  if (read.template === undefined) throw new Error(JSON.stringify(read.findings));
  return read.template;
}

/** What the validator finds in one section's query, as a reader reads the finding. */
function refusalsOf(query: string): string[] {
  const body = `${HEAD}    params:\n      path: .\n      emptyText: { en: Not described, ru: Не описано }\n    query: |\n      ${query}\n`;
  return checkProductTemplates([fileOf(body)], new Map(), []).map((one) => `${one.file}:${String(one.line)}: ${one.path}: ${one.message}`);
}

test('a query that asks only __typename is refused with its file, line and section', () => {
  const refusals = refusalsOf('__typename');
  expect(refusals).toHaveLength(1);
  // The refusal stands on the line the section starts on: `- id: tables` is the third line of the file.
  expect(refusals[0]).toContain('templates/probe.yaml:3: sections.tables.query:');
  expect(refusals[0]).toContain('the query of "tables" asks only __typename');
});

test('an aliased __typename is the same field, and a selection that nests it alone is the same placeholder', () => {
  expect(refusalsOf('t: __typename')).toHaveLength(1);
  expect(refusalsOf('tables: allCodeTable(first: 1) {\n        __typename\n      }')).toHaveLength(1);
});

test('an inline fragment asks what it wraps: a type name alone in it is the same placeholder', () => {
  // `... on Entity { t: __typename }` is the placeholder wearing a fragment: the validator reads the selection the
  // fragment wraps (ALX-2621, finding 5).
  expect(refusalsOf('... on Entity {\n        t: __typename\n      }')).toHaveLength(1);
  expect(refusalsOf('... on Entity {\n        __typename\n        ... on Named { __typename }\n      }')).toHaveLength(1);
});

test('an inline fragment beside a genuine ask is a real selection', () => {
  expect(refusalsOf('... on Entity {\n        id\n        __typename\n      }')).toEqual([]);
});

test('__typename beside a genuine selection is a real ask, not a placeholder', () => {
  expect(refusalsOf('id\n      name\n      __typename')).toEqual([]);
  expect(refusalsOf('tables: allCodeTable(first: 1) {\n        edges { node { id __typename } }\n      }')).toEqual([]);
});

test('a section that states its empty sentence and no query is honest, and holds no placeholder to refuse', () => {
  const honest = 'template: probe\nsections:\n  - id: tables\n    component: text\n    params:\n      path: .\n      emptyText: { en: Not described, ru: Не описано }\n';
  expect(checkProductTemplates([fileOf(honest)], new Map(), [])).toEqual([]);
});
