/**
 * The template validator's judgement is Ajv's, and its findings are the ones the hand-written walk read (ALX-3175): the
 * table below is that behaviour recorded on `3d9eb6887`, before the judgement moved — every keyword the catalogue's
 * templates use, the line each refusal names, and its words. The keywords the walk could not see are refused now.
 */
import { describe, expect, test } from 'bun:test';
import { COMPONENT_NAMES, parametersSchema } from '../src/page-contract/schema.js';
import { readTemplate } from '../src/page-contract/template.js';

/** The findings of one template file as `file:line: path: message`, the way a reader meets them. */
function findingsOf(text: string): string[] {
  return readTemplate(text, { name: 'probe' }).findings.map((one) => `${one.file}:${String(one.line)}: ${one.path}: ${one.message}`);
}

/**
 * One template that breaks one keyword of the dialect, and the finding the validator gave for it before Ajv judged it.
 * Recorded against `src/page-contract/validate.ts` at `3d9eb6887`.
 */
const PARITY: readonly (readonly [name: string, text: string, findings: readonly string[]])[] = [
  ['type', 'template: probe\nsections:\n  - id: picture\n    component: diagram\n    query: id\n    params:\n      depth: deep\n', [
    'templates/probe.yaml:7: sections.picture.params.depth: "sections.picture.params.depth" is string; the schema takes integer',
  ]],
  ['required', 'template: probe\nsections:\n  - id: t\n    component: table\n    query: id\n    params:\n      path: rows\n', [
    'templates/probe.yaml:7: sections.t.params: "sections.t.params" names no "columns": every template section and file names "path", "columns"',
  ]],
  ['additionalProperties', 'template: probe\nsections:\n  - id: header\n    component: header\n    query: id\n    params:\n      titlePath: id\n      carousel: true\n', [
    'templates/probe.yaml:8: sections.header.params.carousel: "sections.header.params" names "carousel", which the schema does not hold: it takes "titlePath", "kindPath", "provenancePath", "metadata-line", "provenanceRepositoryKind", "productTitle", "productCrumb", "chainPath", "trail"',
  ]],
  ['enum', 'template: probe\nsections:\n  - id: carousel\n    component: carousel\n    query: id\n', [
    `templates/probe.yaml:4: sections.0.component: "sections.0.component" is "carousel"; the schema takes one of ${COMPONENT_NAMES.map((one) => JSON.stringify(one)).join(', ')}`,
  ]],
  ['pattern', 'template: probe\nsections:\n  - id: bad-id\n    component: header\n    query: id\n    params: { titlePath: id }\n', [
    'templates/probe.yaml:3: sections.0.id: "sections.0.id" is "bad-id"; it does not match ^[A-Za-z][A-Za-z0-9_]*$',
  ]],
  ['minItems', 'template: probe\nsections:\n  - id: f\n    component: facts\n    query: id\n    params:\n      rows: []\n', [
    'templates/probe.yaml:7: sections.f.params.rows: "sections.f.params.rows" holds 0 entries; it needs at least 1',
  ]],
  ['minProperties', 'template: probe\nsections:\n  - id: f\n    component: header\n    query: id\n    params:\n      titlePath: id\n    title: {}\n', [
    'templates/probe.yaml:8: sections.0.title: "sections.0.title" holds no entry; it needs at least 1',
  ]],
  ['items', 'template: probe\nsections:\n  - id: f\n    component: facts\n    query: id\n    params:\n      rows:\n        - label: Name\n          path: a\n', [
    'templates/probe.yaml:8: sections.f.params.rows.0.label: "sections.f.params.rows.0.label" is string; the schema takes object',
  ]],
  ['oneOf', 'template: probe\nsections:\n  - id: backlinks\n    component: relations\n    query: id\n    params: {}\n', [
    'templates/probe.yaml:6: sections.backlinks.params: "sections.backlinks.params" names no "path": every template section and file names "path"',
  ]],
  ['required at the root', 'sections: []\n', [
    'templates/probe.yaml:1: : the template names no "template": every template section and file names "template"',
  ]],
  ['type of a file-level key', 'template: probe\nextends:\n  - base\nsections: []\n', [
    'templates/probe.yaml:3: extends: "extends" is array; the schema takes string',
  ]],
];

describe('the keywords the catalogue states', () => {
  for (const [name, text, findings] of PARITY) {
    test(`${name} is refused where it was refused before the judgement was Ajv's`, () => {
      expect(findingsOf(text)).toEqual([...findings]);
    });
  }
});

describe('the keywords the walk could not see', () => {
  test('a page size below the least the schema states is refused at its line', () => {
    const text = 'template: probe\nsections:\n  - id: picture\n    component: diagram\n    query: id\n    params:\n      pageSize: 0\n';
    expect(findingsOf(text)).toEqual([
      'templates/probe.yaml:7: sections.picture.params.pageSize: "sections.picture.params.pageSize" is 0; it needs at least 1',
    ]);
  });

  test('a page size above the most the schema states is refused at its line', () => {
    const text = 'template: probe\nsections:\n  - id: picture\n    component: diagram\n    query: id\n    params:\n      pageSize: 500\n';
    expect(findingsOf(text)).toEqual([
      'templates/probe.yaml:7: sections.picture.params.pageSize: "sections.picture.params.pageSize" is 500; it needs at most 200',
    ]);
  });

  test('parameters that fit more than one of the shapes a component allows are refused as fitting two', () => {
    // The walk returned as soon as one shape fitted, so a `source` that named its path beside its evidence — two shapes
    // of the three — was read as either and refused by neither (ALX-3175).
    const text = 'template: probe\nsections:\n  - id: origin\n    component: source\n    query: id\n    params:\n      path: entity\n      evidencePath: evidence\n      repositoryPath: repository\n      repositoryKind: code.repository\n';
    expect(findingsOf(text)).toEqual([
      'templates/probe.yaml:7: sections.origin.params: "sections.origin.params" fits 2 of the shapes the schema allows, and the schema takes one: ("path"), ("evidencePath", "repositoryPath", "repositoryKind")',
    ]);
  });

  test('a relation whose shapes all refuse it is refused for the connection it lacks, and the key beside it for itself', () => {
    // What the shapes say is the choice's business; the key beside them is the node's own. The walk returned at the
    // choice and never asked `additionalProperties`, and the first Ajv translation dropped the key's refusal with the
    // shapes' (ALX-3175, review finding 2).
    const refused = readTemplate('template: probe\nsections:\n  - id: backlinks\n    component: relations\n    query: id\n    params:\n      layout: list\n      carousel: true\n', { name: 'probe' }).findings;
    expect(refused.map((one) => [one.line, one.path])).toEqual([[7, 'sections.backlinks.params'], [8, 'sections.backlinks.params.carousel']]);
    expect(refused[0]?.message).toContain('names no "path"');
    expect(refused[1]?.message).toContain('"sections.backlinks.params" names "carousel", which the schema does not hold');
  });

  test('a relation that fits two shapes is refused for both, and the key it does not hold beside them for itself', () => {
    const text = [
      'template: probe',
      'sections:',
      '  - id: keys',
      '    component: relations',
      '    query: id',
      '    params:',
      '      path: backlinks',
      '      sources:',
      '        - path: outgoing',
      '          direction: outgoing',
      '      columns:',
      '        - label: { en: Constraint }',
      '          path: node.relation',
      '      carousel: true',
      '',
    ].join('\n');
    const refused = readTemplate(text, { name: 'probe' }).findings;
    expect(refused.map((one) => [one.line, one.path])).toEqual([[7, 'sections.keys.params'], [14, 'sections.keys.params.carousel']]);
    expect(refused[0]?.message).toBe('"sections.keys.params" fits 2 of the shapes the schema allows, and the schema takes one: ("path"), ("sources", "columns")');
    expect(refused[1]?.message).toContain('names "carousel", which the schema does not hold');
  });

  test('a key beside the one shape a relation reads is refused', () => {
    // The walk stopped at the shapes a `relations` section may take, so a parameter no schema declares reached the page
    // once one shape fitted (ALX-3175).
    const refused = readTemplate('template: probe\nsections:\n  - id: backlinks\n    component: relations\n    query: id\n    params:\n      path: backlinks\n      carousel: true\n', { name: 'probe' }).findings;
    expect(refused.map((one) => [one.file, one.line, one.path])).toEqual([['templates/probe.yaml', 8, 'sections.backlinks.params.carousel']]);
    expect(refused[0]?.message).toContain('"sections.backlinks.params" names "carousel", which the schema does not hold');
  });
});

test('one component has one parameter schema, so its validator compiles once', () => {
  for (const component of COMPONENT_NAMES) expect(parametersSchema(component)).toBe(parametersSchema(component));
});
