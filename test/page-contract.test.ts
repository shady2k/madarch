/**
 * The page contract (decision 0036, section 9): the starter's base templates compose against the real schema — every
 * type the entity template can open on, the catalogue's type and a type that holds a body — and every composed
 * operation is accepted by graphql-js `validate`. The component and parameter schemas refuse a template that names
 * what the app does not draw, with the file and the line, and inheritance orders a page's sections as section 6 says.
 */
import { describe, expect, test } from 'bun:test';
import { Kind, buildSchema, executeSync, getNamedType, parse, validate, visit, type DocumentNode, type GraphQLNamedType, type GraphQLObjectType } from 'graphql';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  COMPONENT_NAMES, composePage, diagramInputsOf, parametersSchema, readTemplate, resolveTemplate, splitResponse, titleIn,
  type Bootstrap, type TemplateFile,
} from '../src/page-contract/index.js';
import { validateNode } from '../src/page-contract/validate.js';
import { placeholderQueries } from '../src/graph/template-check.js';
import { readdirSync } from 'node:fs';
import { entityTypeNameOf, typeNameOf } from '../src/graphql/names.js';
import { starterSchema } from '../scripts/graphql-starter.js';
import { parseDocument } from 'yaml';

const ROOT = join(import.meta.dir, '..');
const STARTER = join(ROOT, 'src/graphql/starter.graphql');
const PAGES = join(ROOT, 'catalog/templates/pages');

const schema = buildSchema(readFileSync(STARTER, 'utf8'));
const templateNames = ['home', 'entity', 'text', 'catalogue-entity'];

function body(name: string): string {
  return readFileSync(join(PAGES, `${name}.yaml`), 'utf8');
}

const bootstrap: Bootstrap = {
  structureRevision: 'r1',
  home: { id: '00000000-0000-0000-0000-000000000001', kind: 'product', template: 'home' },
  catalogueTemplate: 'catalogue-entity',
  templates: templateNames.map((name) => ({ name, body: body(name) })),
  recordTemplates: [],
  ownTemplates: [],
  roles: ['analyst', 'engineer'],
  roleLeads: [],
};

/** Every object type of the starter schema that implements `Entity`. */
function entityTypes(): string[] {
  return Object.values(schema.getTypeMap())
    .filter((type: GraphQLNamedType): type is GraphQLObjectType => 'getInterfaces' in type && (type as GraphQLObjectType).getInterfaces().some((one) => one.name === 'Entity'))
    .map((type) => type.name)
    .sort();
}

/** The starter catalogue's kinds. */
const starter = starterSchema();

/** The type condition of the entity fragment in a composed operation: the type its page opens on, as the page states it. */
function openedTypes(document: DocumentNode): string[] {
  const opened = new Set<string>();
  visit(document, {
    Field(node) {
      if (node.name.value !== 'entity' || node.selectionSet === undefined) return undefined;
      for (const selection of node.selectionSet.selections) {
        if (selection.kind === Kind.INLINE_FRAGMENT && selection.typeCondition !== undefined) opened.add(selection.typeCondition.name.value);
      }
      return false;
    },
  });
  return [...opened].sort();
}

/**
 * The entity type the built `starter.graphql` opens a kind on, read from the schema's own roots: the node of the kind's
 * list connection, and the catalogue's root for `manifest.kind`, which the generator leaves to `CatalogueEntity`.
 */
function schemaTypeOf(kind: string): string | undefined {
  const fields = schema.getQueryType()?.getFields() ?? {};
  if (kind === 'manifest.kind') {
    const root = fields['catalogueEntity']?.type;
    return root === undefined ? undefined : getNamedType(root).name;
  }
  const field = fields[`all${typeNameOf(kind)}`];
  if (field === undefined) return undefined;
  const connection = getNamedType(field.type) as GraphQLObjectType;
  const edge = getNamedType(connection.getFields()['edges']!.type) as GraphQLObjectType;
  return getNamedType(edge.getFields()['node']!.type).name;
}

/** One address's operation, and the errors the real schema finds in it. */
function composed(address: Parameters<typeof composePage>[1]): { operation: string; errors: readonly string[] } {
  const page = composePage(bootstrap, address);
  if (page.findings.length > 0) return { operation: '', errors: page.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`) };
  return { operation: page.operation, errors: validate(schema, parse(page.operation)).map((error) => error.message) };
}

describe('the starter templates', () => {
  test('every file reads with no finding', () => {
    for (const name of templateNames) {
      const read = readTemplate(body(name), { name });
      expect({ name, findings: read.findings }).toEqual({ name, findings: [] });
      expect(read.template?.name).toBe(name);
    }
  });

  test('every page template of the starter reads with no finding, and none of them asks only __typename', () => {
    // A section that draws no data states the sentence its reader sees, instead of the placeholder query that used to feed
    // it a type name (ALX-2610, flow C). The placeholder is read from the query's AST, by the validator's own rule, so a
    // genuine `__typename` beside a real selection is not refused and an inline fragment hiding one is caught (ALX-2621).
    const failures: string[] = [];
    const files: TemplateFile[] = [];
    for (const file of readdirSync(PAGES).filter((one) => one.endsWith('.yaml')).sort()) {
      const text = readFileSync(join(PAGES, file), 'utf8');
      const read = readTemplate(text, { name: file.slice(0, -'.yaml'.length) });
      for (const finding of read.findings) failures.push(`${finding.file}:${String(finding.line)}: ${finding.message}`);
      if (read.template !== undefined) files.push(read.template);
      for (const section of read.template?.sections ?? []) {
        if ((section.query ?? '').trim() === '' && section.component === 'text' && section.params['emptyText'] === undefined) {
          failures.push(`${file}: the section "${section.id}" holds no query and no emptyText`);
        }
      }
    }
    for (const finding of placeholderQueries(files)) failures.push(`${finding.file}:${String(finding.line)}: ${finding.message}`);
    expect(failures).toEqual([]);
  });

  test('every template of the bootstrap resolves, and the catalogue template extends the base page', () => {
    const templates = new Map<string, TemplateFile>();
    for (const name of templateNames) {
      const read = readTemplate(body(name), { name });
      if (read.template !== undefined) templates.set(name, read.template);
    }
    for (const name of templateNames) expect(resolveTemplate(name, templates).findings).toEqual([]);
    expect(resolveTemplate('catalogue-entity', templates).resolved?.sections.map((one) => one.id)).toEqual(['header', 'fillKind', 'createAuthored', 'facts', 'dependencies', 'records', 'editAuthored', 'details', 'diagram', 'outgoing', 'backlinks']);
    expect(resolveTemplate('text', templates).resolved?.sections.map((one) => one.id)).toEqual(['header', 'editAuthored', 'details', 'body', 'diagram', 'outgoing', 'backlinks']);
  });

  test('the home page composes against the real schema', () => {
    expect(composed({ home: true })).toEqual({ operation: composed({ home: true }).operation, errors: [] });
  });

  test('the entity page composes against every type the schema opens it on', () => {
    // The schema answers which type each kind opens on; the page answers which type it opens on by composing it. Neither
    // list is copied from the other, so a new kind, a retyped kind or a renamed type on either side turns this file red.
    const failures: string[] = [];
    const opened: string[] = [];
    for (const kind of starter.kinds) {
      const page = composePage(bootstrap, { kind, id: '00000000-0000-0000-0000-000000000002' });
      if (page.findings.length > 0) {
        failures.push(`${kind}: ${page.findings.map((finding) => `${finding.file}:${String(finding.line)}: ${finding.message}`).join('; ')}`);
        continue;
      }
      const document = parse(page.operation);
      const errors = validate(schema, document).map((error) => error.message);
      if (errors.length > 0) failures.push(`${kind}: ${errors.join('; ')}`);
      const types = openedTypes(document);
      const expected = schemaTypeOf(kind);
      if (types.length !== 1 || types[0] !== expected) {
        failures.push(`${kind}: the page opens on ${types.length === 0 ? 'no type' : types.join(', ')}, and the schema opens it on ${String(expected)}`);
      }
      opened.push(...types);
    }
    expect(failures).toEqual([]);
    // Every entity type the schema declares is opened by one kind, and every kind opens one.
    expect([...opened].sort()).toEqual(entityTypes());
    // The one kind -> type rule both the composer and this test read agrees with the schema, kind by kind.
    const rule: [string, string | undefined][] = starter.kinds.map((kind) => [kind, entityTypeNameOf(kind)]);
    const fromSchema: [string, string | undefined][] = starter.kinds.map((kind) => [kind, schemaTypeOf(kind)]);
    expect(rule).toEqual(fromSchema);
    // The correction's fact: the catalogue's own kind opens on the single `CatalogueEntity` type (f274f0305, ALX-648
    // 8f03f3946), and no type is generated from its name.
    expect(openedTypes(parse(composePage(bootstrap, { kind: 'manifest.kind', id: '00000000-0000-0000-0000-000000000002' }).operation))).toEqual(['CatalogueEntity']);
    expect(schema.getType('KindManifestKind')).toBeUndefined();
  });

  test('the text page composes on a type that holds a body', () => {
    // The product's page is `home`: what a product says about itself is its fields, not one stored text. A comment holds
    // the text the text page draws, so the page is composed on it (madarch-64o5.109: the page field set left the catalogue).
    const comment = schema.getType('KindComment') as GraphQLObjectType | undefined;
    expect(comment?.getFields()['body']).toBeDefined();
    expect(composed({ template: 'text', kind: 'comment', id: '00000000-0000-0000-0000-000000000003' }).errors).toEqual([]);
  });

  test('the catalogue page composes against the catalogue type', () => {
    expect(composed({ kind: 'catalogue', id: '00000000-0000-0000-0000-000000000004' }).errors).toEqual([]);
  });

  // The tracker is a kind of the catalogue, not a section of the engine (ALX-3617): one card template serves every kind of
  // work and one list template is the kind's catalogue page, both built from the components a product already has. They
  // compose against the starter schema — the list over `instances` and the card over the entity — and neither writes.
  describe('the tracker pages', () => {
    // The graph's own kind names, which a record template binds; the kind's catalogue entry goes by `local.<kind>`.
    const WORK_KINDS = ['native-task', 'task', 'epic', 'feature', 'stage'];
    const tracker: Bootstrap = {
      ...bootstrap,
      templates: ['entity', 'catalogue-entity', 'native-task', 'catalogue-native-task', 'milestone'].map((name) => ({ name, body: body(name) })),
      recordTemplates: [...WORK_KINDS.map((kind) => ({ kind, template: 'native-task' })), { kind: 'milestone', template: 'milestone' }],
      ownTemplates: [{ id: '00000000-0000-0000-0000-000000000007', template: 'catalogue-native-task' }],
    };
    const card = (kind: string) => composePage(tracker, { kind, id: '00000000-0000-0000-0000-000000000008' });
    const list = () => composePage(tracker, { kind: 'catalogue', id: '00000000-0000-0000-0000-000000000007' });

    test('the card of every kind of work composes, shows the request and writes nothing', () => {
      const failures: string[] = [];
      for (const kind of WORK_KINDS) {
        const page = card(kind);
        const where = `${kind}: ${page.findings.map((finding) => `${finding.file}:${String(finding.line)}: ${finding.message}`).join('; ')}`;
        if (page.findings.length > 0) { failures.push(where); continue; }
        if (page.template !== 'native-task') failures.push(`${kind}: the card is ${page.template}`);
        const errors = validate(schema, parse(page.operation)).map((error) => error.message);
        if (errors.length > 0) failures.push(`${kind}: ${errors.join('; ')}`);
        // The request is the entity's own field, and one card serves every kind: no tracker-only root is asked.
        if (!/\boriginalRequest\b/u.test(page.operation)) failures.push(`${kind}: the card asks no original request`);
        // Nothing on the card writes: the authored edit form is gone, and the browser only reads.
        if (page.sections.some((section) => section.component === 'authored')) failures.push(`${kind}: the card holds an authored form`);
        if (page.sections.map((section) => section.id).join(',') !== 'header,request,details,outgoing,backlinks,comments') {
          failures.push(`${kind}: the card's sections are ${page.sections.map((section) => section.id).join(',')}`);
        }
      }
      const milestone = card('milestone');
      expect(milestone.findings).toEqual([]);
      expect(milestone.template).toBe('milestone');
      expect(validate(schema, parse(milestone.operation)).map((error) => error.message)).toEqual([]);
      expect(milestone.operation).toMatch(/\boriginalRequest\b/u);
      expect(milestone.operation).toMatch(/\brelatedHierarchy\b/u);
      expect(milestone.operation).toMatch(/\bstatusWorkflow\b/u);
      expect(milestone.operation).toMatch(/\bentityProblems\b/u);
      expect(milestone.operation).toMatch(/\btruncated\b/u);
      expect(milestone.sections.some((section) => section.component === 'authored')).toBe(false);
      expect(milestone.sections.map((section) => section.id)).toEqual(['header', 'request', 'details', 'stages', 'workOverview', 'outgoing', 'backlinks', 'comments']);
      expect(failures).toEqual([]);
    });

    test('the list of work is the kind\'s catalogue page, in the words a reader picks work by', () => {
      const page = list();
      expect(page.findings).toEqual([]);
      expect(page.template).toBe('catalogue-native-task');
      expect(validate(schema, parse(page.operation)).map((error) => error.message)).toEqual([]);
      expect(page.sections.map((section) => section.id)).toEqual(['header', 'facts', 'records']);
      const records = page.sections.find((section) => section.id === 'records')!;
      expect(records.component).toBe('table');
      const columns = records.params['columns'] as { readonly path: string; readonly values?: Record<string, Record<string, string>> }[];
      expect(columns.map((column) => column.path)).toEqual(['node.label', 'node.status', 'node.priority']);
      expect(columns[1]?.values?.['in_progress']).toEqual({ en: 'In progress', ru: 'В работе' });
      expect(columns[2]?.values?.['p1']).toEqual({ en: 'High', ru: 'Высокий' });
      // The catalogue page's fill and authored-create sections are the catalogue's own machinery, not this list's.
      expect(page.sections.some((section) => section.component === 'authored' || section.component === 'fill-kind')).toBe(false);
    });
  });

  test('one operation aliases every section, and its variables are the ones the page uses', () => {
    const page = composePage(bootstrap, { kind: 'code.file', id: '00000000-0000-0000-0000-000000000005' });
    expect(page.findings).toEqual([]);
    for (const section of page.sections) expect(page.operation).toContain(`${section.alias}:`);
    expect(page.operation).toStartWith('query Page(');
    const declared = [...page.operation.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*):/gu)].map((match) => match[1]).sort();
    // The relations are paged: each asks its size and its cursor, so a page past the fiftieth row is reachable.
    expect(declared).toEqual(['backlinks_after', 'backlinks_first', 'id', 'lang', 'outgoing_after', 'outgoing_first']);
    expect(page.variables['id']).toBe('00000000-0000-0000-0000-000000000005');
    // One operation asks every section: a page view is one request.
    expect(page.operation.match(/^query /gmu)).toHaveLength(1);
  });

  test('the split hands each section the value under its alias', () => {
    const page = composePage(bootstrap, { kind: 'code.file', id: '00000000-0000-0000-0000-000000000006' });
    const data = { s_header: { label: 'a' }, s_diagram: { id: 'x' } };
    expect(splitResponse(page, data)['header']).toEqual({ label: 'a' });
    expect(splitResponse(page, data)['diagram']).toEqual({ id: 'x' });
    expect(splitResponse(page, data)['backlinks']).toBeNull();
  });

  test('a section that asks the graph nothing is drawn by the page and holds no part in the operation', () => {
    // A section that names no query (the file page's tabs) is drawn by the page alone: the operation asks only its data.
    const quiet = body('entity').replace('  - id: header\n', '  - id: tabs\n    component: tabs\n    params:\n      sections: [header]\n  - id: header\n');
    const held: Bootstrap = { ...bootstrap, templates: [{ name: 'entity', body: quiet }] };
    const page = composePage(held, { kind: 'code.file', id: '00000000-0000-0000-0000-000000000009' });
    expect(page.findings).toEqual([]);
    expect(page.sections.map((one) => one.id)).toContain('tabs');
    expect(page.operation).not.toContain('s_tabs');
    expect(validate(schema, parse(page.operation))).toEqual([]);
  });

  test('a section is shown to the role its template names, and to every role without one', () => {
    const withRoles = body('entity').replace('    component: header\n', '    component: header\n    roles: { show: [engineer] }\n');
    const held: Bootstrap = { ...bootstrap, templates: [{ name: 'entity', body: withRoles }], roles: ['engineer', 'analyst'] };
    const engineer = composePage(held, { kind: 'code.file', id: '00000000-0000-0000-0000-000000000007', role: 'engineer' });
    const analyst = composePage(held, { kind: 'code.file', id: '00000000-0000-0000-0000-000000000007', role: 'analyst' });
    expect(engineer.sections.map((one) => one.id)).toContain('header');
    expect(analyst.sections.map((one) => one.id)).not.toContain('header');
    // The reader who reads as everything is every role at once, as `/api/settings` names that reader (madarch-64o5.133).
    const everything = composePage(held, { kind: 'code.file', id: '00000000-0000-0000-0000-000000000007', role: 'everything' });
    expect(everything.sections.map((one) => one.id)).toContain('header');
    // A page composed with no role opens as that reader, never as a role no product declares.
    const unnamed = composePage(held, { kind: 'code.file', id: '00000000-0000-0000-0000-000000000007' });
    expect(unnamed.sections.map((one) => one.id)).toContain('header');
  });

  test('a template an address names is composed, and one it cannot bind is refused', () => {
    const declared = body('entity').replace('template: entity\n', 'template: entity\nvariables:\n  wanted:\n    type: String\n    required: true\n');
    const held: Bootstrap = { ...bootstrap, templates: [{ name: 'entity', body: declared.replace('      id\n      kind\n      label\n', '      id\n      kind\n      label\n      wanted: $wanted\n') }] };
    const missing = composePage(held, { kind: 'code.file', id: '00000000-0000-0000-0000-000000000008' });
    expect(missing.findings[0]?.message).toContain('$wanted is required');
    const bound = composePage(held, { kind: 'code.file', id: '00000000-0000-0000-0000-000000000008', params: { wanted: 'x' } });
    expect(bound.findings).toEqual([]);
    expect(bound.variables['wanted']).toBe('x');
    expect(bound.operation).toContain('$wanted: String');
  });

  test('a template states the text of a title per language, and a blank translation falls back to the words beside it', () => {
    expect(titleIn({ en: 'Facts', ru: 'Факты' }, 'ru')).toBe('Факты');
    expect(titleIn({ en: 'Facts', ru: 'Факты' }, 'de')).toBe('Facts');
    // ALX-2806, finding 4: the selection validation, composition and disclosure render all make skips blank words.
    expect(titleIn({ en: 'Facts', ru: '   ' }, 'ru')).toBe('Facts');
    expect(titleIn({ en: 'Facts', ru: '' }, 'ru')).toBe('Facts');
    expect(titleIn({ en: 'Facts' }, 'ru')).toBe('Facts');
    expect(titleIn({ en: '   ', ru: '' }, 'ru')).toBeUndefined();
    expect(titleIn({ en: '  ', de: 'Tatsachen' }, 'ru')).toBe('Tatsachen');
    expect(titleIn(undefined, 'ru')).toBeUndefined();
  });
});

describe('the template schema', () => {
  const components = (COMPONENT_NAMES as readonly string[]).join(', ');

  test('a section naming an unknown component is refused at its line', () => {
    const text = 'template: probe\nsections:\n  - id: header\n    component: header\n    query: id\n    params: { titlePath: id }\n  - id: carousel\n    component: carousel\n    query: id\n';
    const read = readTemplate(text, { name: 'probe' });
    expect(read.findings.map((one) => `${one.file}:${String(one.line)}: ${one.message}`)).toContain(
      `templates/probe.yaml:8: "sections.1.component" is "carousel"; the schema takes one of ${[...COMPONENT_NAMES].map((one) => JSON.stringify(one)).join(', ')}`,
    );
    expect(components).toContain('header');
  });

  test('a parameter the component does not take is refused at the key it stands on', () => {
    const text = 'template: probe\nsections:\n  - id: header\n    component: header\n    query: id\n    params:\n      titlePath: id\n      carousel: true\n';
    const read = readTemplate(text, { name: 'probe' });
    expect(read.findings[0]?.line).toBe(8);
    expect(read.findings[0]?.message).toContain('"sections.header.params" names "carousel"');
  });

  test('a component\'s required parameter is refused when it is missing', () => {
    const read = readTemplate('template: probe\nsections:\n  - id: t\n    component: table\n    query: id\n    params:\n      path: rows\n', { name: 'probe' });
    expect(read.findings.some((one) => one.message.includes('names no "columns"'))).toBe(true);
  });

  test('a source-link cell without the repository kind its source belongs to is refused at its format', () => {
    // The cell draws the selected assertion's citation as a link into the retained source: without a repository kind the
    // app holds the claims and no address, and would draw their JSON where a reader expects the source (ALX-3074).
    const head = 'template: probe\nsections:\n  - id: triggers\n    component: table\n    query: id\n    params:\n      path: related\n      columns:\n        - label: { en: Source }\n          path: node.nameAssertions\n';
    const refused = readTemplate(`${head}          format: source-link\n`, { name: 'probe' }).findings;
    expect(refused.map((one) => `${one.file}:${String(one.line)}: ${one.path}: ${one.message}`)).toEqual([
      'templates/probe.yaml:11: sections.triggers.params.columns.0.format: a column drawing format "source-link" states no sourceRepository: the cell links the source its assertions cite, and the repository kind is what finds that source in the entity\'s trail',
    ]);
    const stated = `${head}          format: source-link\n          sourceRepository: { trailPath: entity.trail, kind: code.repository }\n`;
    expect(readTemplate(stated, { name: 'probe' }).findings).toEqual([]);
  });

  test('an inherited object name is no component: the template says so and keeps its other findings', () => {
    // A component named `constructor` finds the object's own property where the schema lives, and reading a schema that
    // is not one threw before the findings a page states reached the reader (ALX-2621, finding 2). The name is refused
    // where it stands, with the line, and the rest of the file is still read.
    const text = 'template: probe\nsections:\n  - id: tables\n    component: constructor\n    query: id\n    params:\n      emptyText: { en: Not described }\n';
    const read = readTemplate(text, { name: 'probe' });
    const refused = read.findings.map((one) => `${one.file}:${String(one.line)}: ${one.path}: ${one.message}`);
    expect(refused.some((one) => one.startsWith('templates/probe.yaml:4: sections.0.component:') && one.includes('"constructor"'))).toBe(true);
    expect(read.template).toBeUndefined();
  });

  test('a relation section names the connection it reads, or the sources and columns it draws', () => {
    // A relation section without a path read `.` and vanished, and a `sources` table with no column drew rows of nothing
    // (ALX-3037). Both are refused where the parameters stand, and so is a section that states no parameters at all.
    const empty = 'template: probe\nsections:\n  - id: backlinks\n    component: relations\n    query: backlinks { edges { node { relation } } }\n    params: {}\n';
    const emptyFindings = readTemplate(empty, { name: 'probe' }).findings;
    expect(emptyFindings).toHaveLength(1);
    expect(emptyFindings[0]?.path).toBe('sections.backlinks.params');
    expect(emptyFindings[0]?.message).toContain('names no "path"');
    const silent = 'template: probe\nsections:\n  - id: backlinks\n    component: relations\n    query: backlinks { edges { node { relation } } }\n';
    const silentFindings = readTemplate(silent, { name: 'probe' }).findings;
    expect(silentFindings).toHaveLength(1);
    expect(silentFindings[0]?.message).toContain('the section states no params, and relations answers only with path, or sources');
    const sourceless = 'template: probe\nsections:\n  - id: keys\n    component: relations\n    query: outgoing { edges { node { label } } }\n    params:\n      sources:\n        - path: outgoing\n          direction: outgoing\n';
    expect(readTemplate(sourceless, { name: 'probe' }).findings.length).toBeGreaterThan(0);
    expect(readTemplate(sourceless.replace('      sources:', '      layout: list\n      sources:'), { name: 'probe' }).findings).toEqual([]);
    const drawn = 'template: probe\nsections:\n  - id: keys\n    component: relations\n    query: outgoing { edges { node { label } } }\n    params:\n      sources:\n        - path: outgoing\n          direction: outgoing\n      columns:\n        - label: { en: Constraint }\n          path: node.relation\n';
    expect(readTemplate(drawn, { name: 'probe' }).findings).toEqual([]);
    const one = 'template: probe\nsections:\n  - id: backlinks\n    component: relations\n    query: backlinks { edges { node { relation } } }\n    params:\n      path: backlinks\n';
    expect(readTemplate(one, { name: 'probe' }).findings).toEqual([]);
  });

  test('the query-free form stands only where the component draws its empty sentence', () => {
    // A relation list of no rows is no relation: the page drops the section, so a section of that component that states
    // no query and leans on its `emptyText` would hold nothing at all (ALX-2621, finding 6).
    const relations = 'template: probe\nsections:\n  - id: backlinks\n    component: relations\n    params:\n      path: backlinks\n      emptyText: { en: Nothing links to it yet }\n';
    const refused = readTemplate(relations, { name: 'probe' }).findings;
    expect(refused).toHaveLength(1);
    expect(refused[0]?.line).toBe(3);
    expect(refused[0]?.message).toContain('that component draws no sentence of its own without an answer');
    // A file's text with no address of its own says the sentence its template gave it, so that form stands.
    const fileText = 'template: probe\nsections:\n  - id: source\n    component: file-text\n    params:\n      repositoryPath: repository\n      pathPath: path\n      emptyText: { en: No source yet }\n';
    expect(readTemplate(fileText, { name: 'probe' }).findings).toEqual([]);
  });

  test('a section that holds nothing yet may state the sentence its reader sees instead of a query', () => {
    // The honest empty state: the list the graph does not answer yet says so, and asks the graph nothing (ALX-2610, flow C).
    const honest = 'template: probe\nsections:\n  - id: tables\n    component: text\n    params:\n      path: .\n      emptyText: { en: Not described, ru: Не описано }\n';
    expect(readTemplate(honest, { name: 'probe' }).findings).toEqual([]);
    const empty = readTemplate(honest, { name: 'probe' }).template?.sections[0];
    expect(empty?.query).toBeUndefined();
    expect(empty?.params['emptyText']).toEqual({ en: 'Not described', ru: 'Не описано' });
  });

  test('a template is its file\'s name, and a page needs at least one section of data', () => {
    const renamed = readTemplate('template: other\nsections: []\n', { name: 'probe' });
    expect(renamed.findings[0]?.message).toContain('a template is its file\'s name');
    const noQuery = readTemplate('template: probe\nsections:\n  - id: t\n    component: facts\n    params:\n      rows: [{ label: { en: A }, path: a }]\n', { name: 'probe' });
    expect(noQuery.findings.some((one) => one.message.includes('states no query'))).toBe(true);
  });

  test('every component has a parameter schema a template body is judged by', () => {
    for (const component of COMPONENT_NAMES) {
      const held = parametersSchema(component);
      expect(held['type']).toBe('object');
      const document = parseDocument('rows: []\n');
      expect(validateNode('rows: []\n', document.contents as never, held, 'templates/x.yaml', document)).toBeArray();
    }
  });
});

describe('a template changes a section it inherits without restating it', () => {
  // The inherited page: a base with the three sections the database route inherits from `entity`.
  const base = [
    'template: base',
    'sections:',
    '  - id: header',
    '    component: header',
    '    query: id',
    '    params: { titlePath: id }',
    '  - id: details',
    '    component: details',
    '    title: { en: Details, ru: Сведения }',
    '    query: id',
    '    params: { path: details }',
    '  - id: backlinks',
    '    component: relations',
    '    title: { en: Linked from, ru: Ссылаются }',
    '    query: |',
    '      backlinks(first: $backlinks_first) { edges { node { label } } }',
    '    params: { path: backlinks, pageSize: 10 }',
    '',
  ].join('\n');
  const templatesOf = (text: string): Map<string, TemplateFile> => {
    const templates = new Map<string, TemplateFile>();
    const readBase = readTemplate(base, { name: 'base' });
    expect(readBase.findings).toEqual([]);
    templates.set('base', readBase.template!);
    const read = readTemplate(text, { name: 'derived' });
    expect(read.findings).toEqual([]);
    templates.set('derived', read.template!);
    return templates;
  };

  test('a section with no component keeps what it inherits and changes only how it is drawn', () => {
    const templates = templatesOf([
      'template: derived',
      'extends: base',
      'sections:',
      '  - id: details',
      '    collapsed: true',
      '    title: { en: What the graph states, ru: Что говорит граф }',
      '  - id: backlinks',
      '    collapsed: true',
      '',
    ].join('\n'));
    const resolved = resolveTemplate('derived', templates);
    expect(resolved.findings).toEqual([]);
    const details = resolved.resolved!.sections.find((section) => section.id === 'details')!;
    // Nothing is restated: the component, the query and the parameters are the inherited ones.
    expect({ component: details.component, query: details.query, params: details.params }).toEqual({ component: 'details', query: 'id', params: { path: 'details' } });
    expect(details.title).toEqual({ en: 'What the graph states', ru: 'Что говорит граф' });
    expect(details.collapsed).toBe(true);
    // The untouched sections keep their place and their first-screen form.
    expect(resolved.resolved!.sections.map((section) => [section.id, section.collapsed === true])).toEqual([['header', false], ['details', true], ['backlinks', true]]);
  });

  test('a change that names no inherited section is refused at its line', () => {
    const read = readTemplate([
      'template: derived',
      'extends: base',
      'sections:',
      '  - id: outgoing',
      '    collapsed: true',
      '',
    ].join('\n'), { name: 'derived' });
    const templates = new Map<string, TemplateFile>();
    const readBase = readTemplate(base, { name: 'base' });
    templates.set('base', readBase.template!);
    templates.set('derived', read.template!);
    const refusal = resolveTemplate('derived', templates).findings;
    expect(refusal).toHaveLength(1);
    expect(refusal[0]?.line).toBe(4);
    expect(refusal[0]?.message).toContain('states no component, and neither template derived extends nor derived itself holds a section to change');
  });

  test('a change that restates what it inherits is refused, naming what it said', () => {
    const read = readTemplate([
      'template: derived',
      'extends: base',
      'sections:',
      '  - id: details',
      '    collapsed: true',
      '    query: id',
      '',
    ].join('\n'), { name: 'derived' });
    expect(read.template).toBeUndefined();
    expect(read.findings[0]?.line).toBe(4);
    expect(read.findings[0]?.message).toContain('it may state title, roles, collapsed and after, and it states query');
  });

  test('a change places an inherited section after the section the page holds', () => {
    const templates = templatesOf([
      'template: derived',
      'extends: base',
      'sections:',
      '  - id: details',
      '    title: { en: Graph record, ru: Запись графа }',
      '    after: backlinks',
      '',
    ].join('\n'));
    const resolved = resolveTemplate('derived', templates);
    expect(resolved.findings).toEqual([]);
    // The section stands where the change puts it and still asks what it inherited.
    expect(resolved.resolved!.sections.map((section) => section.id)).toEqual(['header', 'backlinks', 'details']);
    expect(resolved.resolved!.sections[2]?.query).toBe('id');
  });

  test('a change placed after a section the page does not hold is refused at its line', () => {
    const templates = templatesOf([
      'template: derived',
      'extends: base',
      'sections:',
      '  - id: details',
      '    after: missing',
      '',
    ].join('\n'));
    const refusal = resolveTemplate('derived', templates).findings;
    expect(refusal).toHaveLength(1);
    expect({ file: refusal[0]?.file, line: refusal[0]?.line }).toEqual({ file: 'templates/derived.yaml', line: 4 });
    expect(refusal[0]?.message).toContain('is placed after "missing", which the page does not hold');
  });

  test('a template that extends nothing changes only the sections it states', () => {
    const alone = readTemplate([
      'template: alone',
      'sections:',
      '  - id: header',
      '    component: header',
      '    query: id',
      '    params: { titlePath: id }',
      '  - id: details',
      '    collapsed: true',
      '',
    ].join('\n'), { name: 'alone' });
    expect(alone.findings).toEqual([]);
    const refusal = resolveTemplate('alone', new Map([['alone', alone.template!]])).findings;
    expect(refusal).toHaveLength(1);
    // A change of a section the file does not hold is refused where it stands, not skipped by a resolver that only walks
    // the inherited half of the chain (ALX-2703, finding 2).
    expect({ file: refusal[0]?.file, line: refusal[0]?.line }).toEqual({ file: 'templates/alone.yaml', line: 7 });
    expect(refusal[0]?.message).toContain('neither template alone extends nor alone itself holds a section to change');
  });

  test('a section that stands behind a press states the words of its press', () => {
    const read = readTemplate([
      'template: probe',
      'sections:',
      '  - id: dump',
      '    component: details',
      '    query: id',
      '    params: { path: details }',
      '    collapsed: true',
      '',
    ].join('\n'), { name: 'probe' });
    expect(read.template).toBeUndefined();
    expect({ file: read.findings[0]?.file, line: read.findings[0]?.line }).toEqual({ file: 'templates/probe.yaml', line: 3 });
    expect(read.findings[0]?.message).toContain('stands behind a press and states no title');
  });

  test('a change that stands a section without a title behind a press is refused at its line', () => {
    const untitled = readTemplate([
      'template: untitled',
      'sections:',
      '  - id: header',
      '    component: header',
      '    query: id',
      '    params: { titlePath: id }',
      '  - id: dump',
      '    component: details',
      '    query: id',
      '    params: { path: details }',
      '',
    ].join('\n'), { name: 'untitled' });
    expect(untitled.findings).toEqual([]);
    const derived = readTemplate([
      'template: derived',
      'extends: untitled',
      'sections:',
      '  - id: dump',
      '    collapsed: true',
      '',
    ].join('\n'), { name: 'derived' });
    expect(derived.findings).toEqual([]);
    const refusal = resolveTemplate('derived', new Map([['untitled', untitled.template!], ['derived', derived.template!]])).findings;
    expect(refusal).toHaveLength(1);
    expect({ file: refusal[0]?.file, line: refusal[0]?.line }).toEqual({ file: 'templates/derived.yaml', line: 4 });
    expect(refusal[0]?.message).toContain('stands behind a press and states no title');
  });

  test('a changed section keeps the file and the line its query is written in', () => {
    const templates = templatesOf([
      'template: derived',
      'extends: base',
      'sections:',
      '  - id: details',
      '    collapsed: true',
      '',
    ].join('\n'));
    const details = resolveTemplate('derived', templates).resolved!.sections.find((section) => section.id === 'details')!;
    const inherited = readTemplate(base, { name: 'base' }).template!.sections.find((section) => section.id === 'details')!;
    // The query judged is the base's, so a refusal names the base's file and line, not the heir that changed the drawing
    // (ALX-2703, finding 5).
    expect({ file: details.file, line: details.line }).toEqual({ file: inherited.file, line: inherited.line });
    expect(details.file).toBe('templates/base.yaml');
    expect(details.collapsed).toBe(true);
  });
});

test('an explicit exclusion is applied to inherited sections before adding local sections', () => {
  const make = (name: string, text: string) => readTemplate(`template: ${name}\n${text}\n`, { name }).template!;
  const templates = new Map([
    ['base', make('base', 'sections: [{ id: picture, component: header, params: { titlePath: label } }]')],
    ['child', make('child', 'extends: base\nexcludeSections: [picture]\nsections: [{ id: picture, component: search }]')],
    ['invalid', make('invalid', 'extends: base\nexcludeSections: [missing]\nsections: []')],
  ]);
  expect(resolveTemplate('child', templates).resolved?.sections.map(section => section.component)).toEqual(['search']);
  expect(resolveTemplate('invalid', templates).findings[0]).toMatchObject({ file: 'templates/invalid.yaml', line: 3, path: 'excludeSections' });
});

/**
 * A kind's own page over the base template (madarch-47vw.23): the base adds the graph's raw record of every entity and its
 * relation lists, and a kind whose page documents it for a reader leaves those out by id with the one mechanism the page
 * contract holds (`excludeSections`, the ER change's, used here rather than reimplemented). The page must still compose
 * and validate, so the exclusion is proven on the real starter schema and not on the YAML's shape.
 */
describe('a page that leaves out inherited sections', () => {
  const BASE = [
    'template: base',
    'sections:',
    '  - id: header',
    '    component: header',
    '    query: id',
    '    params: { titlePath: id }',
    '  - id: details',
    '    component: details',
    '    query: |',
    '      details { name }',
    '    params: { path: details }',
    '  - id: outgoing',
    '    component: relations',
    '    query: |',
    '      outgoing(first: 10) { totalCount }',
    '    params: { path: outgoing }',
    '',
  ].join('\n');
  const CHILD = [
    'template: child',
    'extends: base',
    'excludeSections: [details, outgoing]',
    'journal-link: bottom',
    'sections:',
    '  - id: facts',
    '    component: facts',
    '    query: id',
    '    params:',
    '      rows: [{ label: { en: Name }, path: id }]',
    '',
  ].join('\n');

  const read = (files: readonly (readonly [string, string])[]): Map<string, TemplateFile> => new Map(files.map(([name, text]) => {
    const template = readTemplate(text, { name }).template;
    expect(template).toBeDefined();
    return [name, template!] as const;
  }));

  test('the section ids a page leaves out are gone and the rest keep the base order', () => {
    const resolved = resolveTemplate('child', read([['base', BASE], ['child', CHILD]]));
    expect(resolved.findings).toEqual([]);
    expect(resolved.resolved?.sections.map((one) => one.id)).toEqual(['header', 'facts']);
    expect(resolved.resolved?.journalLink).toBe('bottom');
  });

  test('a base template that names no journal place leaves the link at the top', () => {
    const resolved = resolveTemplate('base', read([['base', BASE]]));
    expect(resolved.resolved?.journalLink).toBe('top');
  });

  test('a page that leaves out a section the inherited page does not hold is refused with its file', () => {
    const text = 'template: child\nextends: base\nexcludeSections: [backlinks]\nsections: []\n';
    const resolved = resolveTemplate('child', read([['base', BASE], ['child', text]]));
    expect(resolved.findings.map((one) => `${one.file}: ${one.message}`)).toEqual([
      'templates/child.yaml: the template excludes "backlinks", which it does not inherit',
    ]);
  });

  test('a journal place the schema does not declare is refused at its key', () => {
    const text = 'template: probe\njournal-link: side\nsections: []\n';
    const refused = readTemplate(text, { name: 'probe' }).findings;
    expect(refused.some((one) => one.path === 'journal-link')).toBe(true);
  });

  test('the database route\'s own pages leave the graph record out and state each screen from its dense header down', () => {
    const files = ['entity', 'code-database', 'code-table', 'code-column', 'code-index'].map((name) => [name, body(name)] as const);
    const held = read(files);
    for (const name of ['code-database', 'code-table', 'code-column', 'code-index']) {
      const resolved = resolveTemplate(name, held);
      expect({ name, findings: resolved.findings }).toEqual({ name, findings: [] });
      const ids = resolved.resolved!.sections.map((one) => one.id);
      expect([name, ids.includes('details')]).toEqual([name, false]);
      expect([name, ids.includes('outgoing')]).toEqual([name, false]);
      expect([name, ids.includes('backlinks')]).toEqual([name, false]);
      expect(resolved.resolved!.journalLink).toBe('bottom');
    }
    // An index is a structure over columns: its page holds no picture, and the ER pages keep theirs.
    const index = resolveTemplate('code-index', held).resolved!;
    expect(index.sections.some((one) => one.component === 'diagram')).toBe(false);
    expect(index.sections.map((one) => one.id)).toContain('facts');
    for (const name of ['code-database', 'code-table']) {
      expect(resolveTemplate(name, held).resolved!.sections.some((one) => one.component === 'diagram')).toBe(true);
    }
    // The database states its repository and its whole-database counts in the header's one metadata line, and the
    // scope note explains which declarations the reader will see before the schema diagram.
    const database = resolveTemplate('code-database', held).resolved!;
    expect(database.sections.map((one) => one.id)).toEqual(['header', 'schema_scope', 'diagram', 'editAuthored', 'tables', 'migrations', 'mentions']);
    const header = database.sections[0]!;
    expect(header.component).toBe('header');
    const metadata = header.params['metadata-line'] as readonly { readonly path: string; readonly format?: string; readonly entityPath?: string }[];
    expect(metadata.map((one) => one.path)).toEqual([
      'repository.edges.0.node.node.label',
      'tables.totalCount',
      'columns',
      'indexes',
    ]);
    // The counts are numbers, so a reader compares them down the line: the arrow is not drawn for a repository's name.
    expect(metadata.map((one) => one.format ?? 'text')).toEqual(['text', 'number', 'number', 'number']);
    expect(metadata[0]?.entityPath).toBe('repository.edges.0.node.node');
    expect(header.params['provenancePath']).toBe('nameAssertions');
    // One row, in the source's own words: a source that describes no migrations says so instead of a raw token or an
    // empty heading (madarch-47vw.40).
    const facts = database.sections.filter((one) => one.component === 'facts');
    expect(facts.map((one) => one.id)).toEqual(['migrations']);
    const rows = facts[0]!.params['rows'] as readonly { readonly path: string; readonly values: Record<string, Record<string, string>> }[];
    expect(rows.map((row) => row.path)).toEqual(['migrations']);
    expect(rows[0]?.values['not-described']).toEqual({
      en: 'The source does not describe this database\'s migrations.',
      ru: 'Источник не описывает миграции этой базы.',
    });
    // A table is its columns: they open the page, and each row says what one column is without a column of dashes. A
    // reachable page is a link, so a foreign key reads as the column it points at rather than as the number one.
    const table = resolveTemplate('code-table', held).resolved!;
    expect(table.sections.map((one) => one.id)).toEqual([
      'header', 'warnings', 'structure', 'editAuthored', 'columns', 'indexes', 'triggers', 'diagram', 'definition', 'mentions',
    ]);
    expect(table.sections.find((one) => one.id === 'structure')).toMatchObject({
      component: 'tabs',
      params: { keepVisited: true },
    });
    const columns = table.sections.find((one) => one.id === 'columns')!;
    const declared = columns.params['columns'] as readonly {
      readonly path: string; readonly format?: string; readonly badges?: readonly { readonly path: string }[];
    }[];
    expect(declared.map((one) => one.path)).toEqual([
      'node.label', 'node.type', 'node.references', 'node.indexes',
    ]);
    expect(declared[0]?.badges?.map((badge) => badge.path)).toEqual(['node.primaryKey', 'node.unique', 'node.references.edges.0.node']);
    expect(declared.find((one) => one.path === 'node.references')?.format).toBe('links');
    expect(declared.find((one) => one.path === 'node.indexes')?.format).toBe('chips');
    const indexTable = table.sections.find((one) => one.id === 'indexes')!;
    const indexColumns = indexTable.params['columns'] as readonly { readonly path: string; readonly format?: string }[];
    expect(indexColumns.find((one) => one.path === 'node.unique')?.format).toBe('badges');
    expect(table.sections.find((one) => one.id === 'diagram')!.params['hideWhenIsolated']).toBe(true);
    // The column page states its type, its table and the column it points at under the title, its properties without
    // empty rows, the picture of its own links, its links as chips, and the statement it was read from at the bottom.
    const column = resolveTemplate('code-column', held).resolved!;
    expect(column.sections.map((one) => one.id)).toEqual(['header', 'editAuthored', 'properties', 'diagram', 'references', 'indexes', 'referencedBy', 'definition', 'mentions']);
    // The picture is the server's own neighbourhood of the column, drawn by archify, and it stands only while one of the
    // links it names exists: a column with no foreign key, no reference and no index draws no frame and no title
    // (ALX-3114).
    const columnDiagram = column.sections.find((one) => one.id === 'diagram')!;
    expect(columnDiagram.component).toBe('diagram');
    expect(columnDiagram.params['hideWhenEmpty']).toEqual(['refersTo', 'referredBy', 'inIndex']);
    expect(columnDiagram.params['depth']).toBe(1);
    expect(columnDiagram.query).toContain('codeForeignKey(');
    expect(columnDiagram.query).toContain('codeForeignKeyOf(');
    expect(columnDiagram.query).toContain('codeIndexColumnsOf(');
    const columnHeader = column.sections[0]!;
    const columnMetadata = columnHeader.params['metadata-line'] as readonly { readonly path: string; readonly entityPath?: string }[];
    expect(columnMetadata.map((one) => [one.path, one.entityPath === undefined])).toEqual([
      ['type', true],
      ['nullable', true],
      ['table.edges.0.node.node.label', false],
      ['references.edges.0.node.node.label', false],
    ]);
    expect(column.sections.find((one) => one.id === 'properties')!.params['omitEmpty']).toBe(true);
    for (const id of ['references', 'indexes', 'referencedBy']) {
      const section = column.sections.find((one) => one.id === id)!;
      expect([id, section.component, section.params['layout']]).toEqual([id, 'relations', 'chips']);
    }
    expect(column.sections.find((one) => one.id === 'definition')!.component).toBe('source');
  });

  test('all database relation sections exclude each structural edge in both directions', () => {
    const names = ['code.has-column', 'code.column-table', 'code.has-index', 'code.index-table', 'code.index-columns', 'code.foreign-key', 'code.table-database', 'code.trigger-table'];
    const catalogue = readFileSync(join(import.meta.dir, '../catalog/catalog.yaml'), 'utf8');
    for (const name of names) expect(catalogue).toContain(`name: ${name}`);
    for (const template of ['code-database', 'code-table', 'code-column', 'code-index']) {
      const section = readTemplate(body(template), { name: template }).template!.sections.find(one => one.id === 'mentions')!;
      expect(section.params['omitEmpty']).toBe(true);
      for (const name of names) expect(section.query!.split(`"${name}"`)).toHaveLength(3);
    }
  });

  test('the database route\'s pages compose and validate against the starter schema', () => {
    const files = ['entity', 'code-database', 'code-table', 'code-column', 'code-index'].map((name) => [name, body(name)] as const);
    const routeBootstrap: Bootstrap = {
      ...bootstrap,
      templates: [...files.map(([name, text]) => ({ name, body: text })), { name: 'catalogue-entity', body: body('catalogue-entity') }],
      recordTemplates: [
        { kind: 'code.database', template: 'code-database' },
        { kind: 'code.table', template: 'code-table' },
        { kind: 'code.column', template: 'code-column' },
        { kind: 'code.index', template: 'code-index' },
      ],
    };
    const id = '00000000-0000-0000-0000-00000000beef';
    for (const kind of ['code.database', 'code.table', 'code.column', 'code.index']) {
      const composition = composePage(routeBootstrap, { kind, id });
      expect(composition.findings).toEqual([]);
      expect(validate(schema, parse(composition.operation)).map((error) => error.message)).toEqual([]);
      expect(openedTypes(parse(composition.operation))).toContain(entityTypeNameOf(kind));
    }
  });

  test('a root section that asks two root fields answers each under its own alias and by the name its query gives it', () => {
    const text = [
      'template: probe',
      'sections:',
      '  - id: facts',
      '    component: facts',
      "    'on': root",
      '    query: |',
      '      record: entity(id: $id) { ... on KindCodeDatabase { name } }',
      '      indexes: relationProjection(id: $id, mode: MEMBERS, fieldOwner: {edge: "code.index-table", direction: OUT}, first: 0) { fieldCount }',
      '    params:',
      '      rows: [{ label: { en: Name }, path: entity.name }]',
      '',
    ].join('\n');
    const composed = composePage({ ...bootstrap, templates: [{ name: 'probe', body: text }], recordTemplates: [] }, { template: 'probe', id: 'x' });
    expect(composed.findings).toEqual([]);
    const facts = composed.sections[0]!;
    expect(facts.rootFields).toEqual([{ name: 'record', alias: 's_facts_record' }, { name: 'indexes', alias: 's_facts_indexes' }]);
    // The template's own alias names the reader's field; the operation's alias is the section's, so no two sections share one.
    expect(parse(composed.operation)).toBeDefined();
    expect(validate(schema, parse(composed.operation)).map((error) => error.message)).toEqual([]);
    expect(splitResponse(composed, { s_facts_record: { name: 'src' }, s_facts_indexes: { fieldCount: 13 } })).toEqual({
      facts: { record: { name: 'src' }, indexes: { fieldCount: 13 } },
    });
  });

  test('multi-field aliases cannot collide with another section name', () => {
    const text = [
      'template: probe',
      'sections:',
      '  - id: facts',
      '    component: facts',
      "    'on': root",
      '    query: |',
      '      record: entity(id: $id) { id }',
      '      indexes: relationProjection(id: $id, mode: MEMBERS, fieldOwner: {edge: "code.index-table", direction: OUT}, first: 0) { fieldCount }',
      '    params:',
      '      rows: [{ label: { en: Indexes }, path: indexes.fieldCount }]',
      '  - id: facts_indexes',
      '    component: facts',
      "    'on': root",
      '    query: |',
      '      indexes: relationProjection(id: $id, mode: MEMBERS, fieldOwner: {edge: "code.index-table", direction: OUT}, first: 1) { fieldCount }',
      '    params:',
      '      rows: [{ label: { en: Indexes }, path: indexes.fieldCount }]',
    ].join('\n');
    const page = composePage({ ...bootstrap, templates: [{ name: 'probe', body: text }], recordTemplates: [] }, { template: 'probe', id: 'x' });
    expect(page.findings).toEqual([]);
    expect(validate(schema, parse(page.operation)).map((error) => error.message)).toEqual([]);
    const fields = page.sections[0]!.rootFields!;
    expect(fields[1]!.alias).not.toBe(page.sections[1]!.alias);
    expect(splitResponse(page, { [fields[0]!.alias]: { id: 'x' }, [fields[1]!.alias]: { fieldCount: 3 }, [page.sections[1]!.alias]: { fieldCount: 7 } })).toEqual({
      facts: { record: { id: 'x' }, indexes: { fieldCount: 3 } }, facts_indexes: { fieldCount: 7 },
    });
  });

  test('two sections reusing one alias with different arguments keep their own answers', () => {
    const text = [
      'template: probe',
      'sections:',
      '  - id: here',
      '    component: facts',
      "    'on': root",
      '    query: |',
      '      indexes: relationProjection(id: $id, mode: MEMBERS, fieldOwner: {edge: "code.index-table", direction: OUT}, first: 0) { fieldCount }',
      '    params:',
      '      rows: [{ label: { en: Indexes }, path: indexes.fieldCount }]',
      '  - id: there',
      '    component: facts',
      "    'on': root",
      '    query: |',
      '      indexes: relationProjection(id: $id, mode: MEMBERS, fieldOwner: {edge: "code.index-table", direction: OUT}, first: 1) { fieldCount }',
      '    params:',
      '      rows: [{ label: { en: Indexes }, path: indexes.fieldCount }]',
      '',
    ].join('\n');
    const composed = composePage({ ...bootstrap, templates: [{ name: 'probe', body: text }], recordTemplates: [] }, { template: 'probe', id: 'x' });
    expect(composed.findings).toEqual([]);
    // Both sections ask one field, so each answer is the field itself under the section's own alias.
    expect(composed.sections.map((one) => one.alias)).toEqual(['s_here', 's_there']);
    expect(composed.operation.match(/relationProjection/gu)).toHaveLength(2);
    expect(composed.operation).not.toMatch(/: indexes:/u);
    expect(validate(schema, parse(composed.operation)).map((error) => error.message)).toEqual([]);
    expect(splitResponse(composed, { s_here: { fieldCount: 4 }, s_there: { fieldCount: 9 } })).toEqual({
      here: { fieldCount: 4 }, there: { fieldCount: 9 },
    });
  });

  test('compatible repeated root keys merge their selections and keep a single-field response', () => {
    const call = 'indexes: relationProjection(id: $id, mode: MEMBERS, fieldOwner: {edge: "code.index-table", direction: OUT}, first: 0)';
    const text = [
      'template: probe',
      'sections:',
      '  - id: facts',
      '    component: facts',
      "    'on': root",
      '    query: |',
      `      ${call} { fieldCount }`,
      `      ... on Query { ${call} { totalCount } }`,
      '    params:',
      '      rows: [{ label: { en: Indexes }, path: fieldCount }]',
    ].join('\n');
    const page = composePage({ ...bootstrap, templates: [{ name: 'probe', body: text }] }, { template: 'probe', id: 'x' });
    expect(page.findings).toEqual([]);
    const document = parse(page.operation);
    expect(validate(schema, document)).toEqual([]);
    expect(page.sections[0]?.rootFields).toBeUndefined();
    const answer = executeSync({
      schema, document, variableValues: page.variables, rootValue: { relationProjection: { fieldCount: 3, totalCount: 7 } },
    });
    expect(answer.errors).toBeUndefined();
    expect(splitResponse(page, answer.data)).toEqual({ facts: { fieldCount: 3, totalCount: 7 } });
  });

  test('one root field keeps the answer itself, so every template that asks one reads what it read before', () => {
    const single = [
      'template: probe',
      'sections:',
      '  - id: facts',
      '    component: facts',
      "    'on': root",
      '    query: id',
      '    params:',
      '      rows: [{ label: { en: Name }, path: name }]',
      '',
    ].join('\n');
    const one = composePage({ ...bootstrap, templates: [{ name: 'probe', body: single }], recordTemplates: [] }, { template: 'probe', id: 'x' });
    expect(one.sections[0]?.rootFields).toBeUndefined();
    expect(splitResponse(one, { s_facts: { name: 'src' } })['facts']).toEqual({ name: 'src' });
  });

  test('database entity catalogues compose against the starter schema', () => {
    for (const kind of ['table', 'column', 'index']) {
      const name = `catalogue-code-${kind}`;
      const listBootstrap: Bootstrap = {
        ...bootstrap,
        templates: ['entity', 'catalogue-entity', name].map(template => ({ name: template, body: body(template) })),
        ownTemplates: [{ id: '00000000-0000-0000-0000-0000000000aa', template: name }],
      };
      const composition = composePage(listBootstrap, { kind: 'catalogue', id: '00000000-0000-0000-0000-0000000000aa', view: 'records' });
      expect({ name, findings: composition.findings }).toEqual({ name, findings: [] });
      expect({ name, errors: validate(schema, parse(composition.operation)).map(error => error.message) }).toEqual({ name, errors: [] });
    }
  });

  test('the databases list states whole-database counts and composes against the starter schema', () => {
    const listBootstrap: Bootstrap = {
      ...bootstrap,
      templates: [
        { name: 'entity', body: body('entity') },
        { name: 'catalogue-entity', body: body('catalogue-entity') },
        { name: 'catalogue-code-database', body: body('catalogue-code-database') },
      ],
      ownTemplates: [{ id: '00000000-0000-0000-0000-0000000000aa', template: 'catalogue-code-database' }],
    };
    const composition = composePage(listBootstrap, { kind: 'catalogue', id: '00000000-0000-0000-0000-0000000000aa', view: 'records' });
    expect(composition.findings).toEqual([]);
    expect(validate(schema, parse(composition.operation)).map((error) => error.message)).toEqual([]);
    expect(composition.sections.map((one) => one.id)).toEqual(['header', 'stats', 'fillKind', 'createAuthored', 'records']);
    const records = composition.sections.find((one) => one.id === 'records')!;
    const columns = records.params['columns'] as readonly {
      readonly path: string; readonly format?: string; readonly unspecified?: Record<string, string>; readonly hideIfAllEmpty?: boolean;
    }[];
    expect(columns.map((column) => column.path)).toEqual([
      'node.label', 'node.tables.totalCount', 'node.columns', 'node.indexes', 'node.relations.totalCount', 'node.dbms',
    ]);
    // Every count a reader compares down the column is a number, and the page's own heading is the only heading: the
    // section states no second title (madarch-47vw.40).
    expect(columns.filter((column) => column.format === 'number').map((column) => column.path)).toEqual(['node.tables.totalCount', 'node.columns', 'node.indexes', 'node.relations.totalCount']);
    expect(records.title).toBeUndefined();
    // The management system stands only while some database states one, and a row that states none says so.
    expect(columns.at(-1)?.hideIfAllEmpty).toBe(true);
    expect(columns.at(-1)?.unspecified).toEqual({ en: 'Not stated', ru: 'Не указана' });
    // The tables amount is the whole database's, counted in one question for the page (`totalCount` of the batched
    // relation), never a nested list the page had to cut.
    expect(records.query ?? (bootstrap.templates.find((one) => one.name === 'catalogue-code-database')?.body ?? '')).toContain('totalCount');
  });
});

/**
 * The names a page's pictures are drawn from (the review of ALX-3478, finding 2): a diagram's own query and the graph's
 * contract, never a mention of a kind anywhere on the page. The ERD of a database reads its tables and columns through the
 * projection's types and its edges; the relations block beside it excludes `code.trigger-table`, and a trigger published
 * later is no input of the picture — while the same name stated whole in a diagram's own query is one.
 */
test('a page\'s picture inputs are the diagram queries\' own names, whole and by the graph contract', () => {
  const composition = {
    template: 'probe', operation: '', variables: {}, findings: [],
    sections: [
      { id: 'mentions', alias: 's_mentions', component: 'relations', on: 'root', replace: false, line: 1, params: {}, query: 'outgoing(excludeEdges: ["quill.sheet-list"]) { edges { node { edge label to { id kind label } } } totalCount }' },
      { id: 'diagram', alias: 's_diagram', component: 'diagram', on: 'root', replace: false, line: 1, params: {},
        query: 'relationProjection(id: $id, mode: MEMBERS, members: {edge: "quill.file-box", direction: OUT}, link: "quill.file-link") { edges { node { entity { id kind label ... on KindQuillFile { name } } } } }' },
    ],
  } as unknown as Parameters<typeof diagramInputsOf>[0];
  const inputs = diagramInputsOf(composition, ['quill.file', 'quill.sheet']);
  // The picture's own kind, stated as the type the schema derives for it, and the edges it reads, stated whole.
  expect([...inputs].sort()).toEqual(['quill.file', 'quill.file-box', 'quill.file-link']);
  // A kind another section only excludes is no input, however often the page states its name.
  expect(inputs.has('quill.sheet')).toBe(false);
});
