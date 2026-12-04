/**
 * A product's page templates checked for page diagnostics (decision 0036, sections 6 and 9): every file is read against the
 * template schema, its inheritance is resolved, and the operation each bound template composes is validated against the
 * schema the product's manifest derives. A template naming an unknown component or parameter, a section placed after a
 * section the page does not hold, or a query a type of the product cannot answer is reported with the file and the line.
 *
 * The bindings checked are the ones the product declares: its kinds' record templates, its catalogue and home
 * templates, and the base `entity` every unbound kind falls back to (against every kind).
 */
import { Kind, buildSchema, parse, validate, visit, type DocumentNode, type SelectionSetNode } from 'graphql';
import { publishedManifestOf } from '../graphql/manifest.js';
import { graphqlSchemaOf } from '../graphql/schema.js';
import { homeKind, type KindsManifest } from '../product/manifest/kinds.js';
import { byCodePoint } from '../model/order.js';
import { composePage, templateFor, type PageAddress } from '../page-contract/compose.js';
import { resolveTemplate, type TemplateFile } from '../page-contract/template.js';
import type { TemplateFinding } from '../page-contract/validate.js';
import { erdProjectionProblem } from './erd-projection-contract.js';
import { templateBootstrap, templatesOf } from './product-templates.js';

/**
 * The sections whose query asks the graph for nothing but a type name (ALX-2610, flow C): a `__typename`-only selection is
 * the placeholder that used to satisfy the reader of a section that draws no data, and a page must state its honest empty
 * sentence instead. Any alias of the field is the same field; `__typename` beside a real selection is a genuine ask.
 */
/**
 * The placeholder queries of a product's files (ALX-2610, flow C): a section whose query asks the graph for nothing but a
 * type name is the shape that used to satisfy the reader of a section that draws no data. A product's starter templates
 * are held to this same rule, read from the AST rather than from the text (ALX-2621, finding 5).
 */
export function placeholderQueries(files: readonly TemplateFile[]): TemplateFinding[] {
  const findings: TemplateFinding[] = [];
  for (const file of files) {
    for (const section of file.sections) {
      const query = (section.query ?? '').trim();
      if (query === '') continue;
      let document: DocumentNode;
      try {
        // A section's query is a selection set, which the composer wraps in the operation it asks: `{ __typename }` is the
        // smallest placeholder the graph answers.
        document = parse(`{\n${query}\n}`);
      } catch {
        // A query that does not parse is refused where the page composes, with the section it stands in.
        continue;
      }
      if (!asksOnlyTypeNames(document)) continue;
      findings.push({
        file: file.file,
        line: section.line,
        path: `sections.${section.id}.query`,
        message: `the query of "${section.id}" asks only __typename: a section's data is the graph's answer to a selection of fields, and a section that holds nothing yet states the emptyText its reader sees`,
      });
    }
  }
  return findings;
}

/**
 * Whether everything an operation asks is a type name: a `__typename` field, alone or as the whole of a selection. An
 * inline fragment is the same ask as the selection it wraps, so `... on Entity { type: __typename }` asks a type name
 * and nothing else (ALX-2621, finding 5).
 */
function asksOnlyTypeNames(document: DocumentNode): boolean {
  const operations = document.definitions.filter((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  return operations.length > 0 && operations.every((operation) => onlyTypeNames(operation.selectionSet));
}

function onlyTypeNames(selectionSet: SelectionSetNode): boolean {
  if (selectionSet.selections.length === 0) return false;
  return selectionSet.selections.every((selection) => {
    if (selection.kind === Kind.INLINE_FRAGMENT) return onlyTypeNames(selection.selectionSet);
    return selection.kind === Kind.FIELD
      && (selection.name.value === '__typename' || (selection.selectionSet !== undefined && onlyTypeNames(selection.selectionSet)));
  });
}

/** The address a template is checked at: an id stands in for the page's entity, which the validity of a query never reads. */
const PLACEHOLDER_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Every finding of a product's templates: the files' own, their inheritance's, and each bound page against the schema.
 * The files come from the graph, as entities of the kind its manifest declares for page templates (the owner's decision of
 * 2026-11-15): a page is judged against the templates of the revision it reads, and the folder is never opened here.
 */
export function checkProductTemplates(files: readonly TemplateFile[], bodies: ReadonlyMap<string, string>, ownFindings: readonly TemplateFinding[], manifest?: KindsManifest): TemplateFinding[] {
  const findings: TemplateFinding[] = [...ownFindings, ...placeholderQueries(files)];
  if (manifest === undefined) return findings;
  const read = { present: true as const, manifest };
  // A product with no templates draws no page: nothing of its own is checked, and nothing is refused for it.
  if (files.length === 0 && ownFindings.length === 0) return findings;
  const templates = templatesOf(files, bodies, ownFindings);
  const byName = new Map<string, TemplateFile>(files.map((one) => [one.name, one]));
  // Inheritance: every template of the product resolves, bound or not, so a broken base is named where it stands.
  for (const template of files) findings.push(...resolveTemplate(template.name, byName).findings);
  const bootstrap = templateBootstrap(templates);
  const schema = buildSchema(graphqlSchemaOf(publishedManifestOf(read.manifest)));
  const lineOfSection = (template: string, alias: string): TemplateFinding => {
    const section = resolveTemplate(template, byName).resolved?.sections.find((one) => `s_${one.id}` === alias);
    // A section names the file and the line it is written in, even where a template that extends it changed how it is
    // drawn: the query judged is the query of that file (madarch-47vw.20).
    return { file: section?.file ?? byName.get(template)?.file ?? `templates/${template}.yaml`, line: section?.line ?? 1, path: `sections.${section?.id ?? alias}`, message: '' };
  };
  // A required Int may supply the ERD page size, so use a placeholder that allows pagination.
  const placeholder = (type: string): string => type === 'Boolean' ? 'false' : type === 'Int' ? '1' : type === 'Float' ? '0' : type === 'JSON' ? 'null' : type.startsWith('[') ? '[]' : 'x';
  const check = (address: PageAddress, template: string, at: string, onlySection?: string): void => {
    const variables = resolveTemplate(template, byName).resolved?.variables ?? {};
    const params = Object.fromEntries(Object.entries(variables).filter(([, declared]) => declared.required && declared.default === undefined)
      .map(([name, declared]) => [name, placeholder(declared.type)]));
    const composition = composePage(bootstrap, { ...address, params }, onlySection);
    for (const finding of composition.findings) findings.push({ ...finding, message: `${at}: ${finding.message}` });
    if (composition.findings.length > 0) return;
    const section = onlySection === undefined ? undefined : composition.sections[0];
    if (composition.operation === '') {
      if (section !== undefined) findings.push({ ...lineOfSection(template, section.alias), message: `${at}: the diagram must read one root relationProjection` });
      return;
    }
    let document;
    try {
      document = parse(composition.operation);
    } catch (error) {
      const place = section === undefined ? { file: `templates/${template}.yaml`, line: 1, path: '' } : lineOfSection(template, section.alias);
      findings.push({ ...place, message: `${at}: the composed operation does not parse: ${(error as Error).message}` });
      return;
    }
    if (section !== undefined) {
      const problem = erdProjectionProblem(document, section, composition.variables);
      if (problem !== undefined) findings.push({ ...lineOfSection(template, section.alias), message: `${at}: ${problem}` });
    }
    for (const error of validate(schema, document)) {
      let alias = '';
      const position = error.nodes?.[0]?.loc?.start;
      visit(document, {
        Field(node) {
          if (node.alias !== undefined && position !== undefined && node.loc !== undefined && node.loc.start <= position && position < node.loc.end) {
            alias = node.alias.value;
            return false;
          }
          return undefined;
        },
      });
      const place = alias === '' ? { file: `templates/${template}.yaml`, line: 1, path: '' } : lineOfSection(template, alias);
      findings.push({ ...place, message: `${at}: ${error.message}` });
    }
  };
  // Check root projection sections even on own templates, which are bound by
  // entity ID and don't necessarily declare a kind for their subject queries.
  for (const file of files) {
    const sections = resolveTemplate(file.name, byName).resolved?.sections ?? [];
    for (const section of sections) {
      if (section.component === 'diagram' && section.params['variant'] === 'erd') {
        check({ template: file.name, id: PLACEHOLDER_ID }, file.name, `the ERD in "${file.name}"`, section.id);
      }
    }
  }
  const bound = new Set<string>();
  for (const kind of [...templates.records.keys()].sort(byCodePoint)) {
    const template = templates.records.get(kind)!;
    bound.add(template);
    check({ template, kind, id: PLACEHOLDER_ID }, template, `the record template of the kind "${kind}"`);
  }
  // The catalogue's page is the product's own template; checked against the type the graph answers it as.
  check({ template: templates.catalogue, kind: 'catalogue', id: PLACEHOLDER_ID }, templates.catalogue, 'the catalogue template');
  const home = homeKind(read.manifest);
  if (home !== undefined) check({ template: templateFor(bootstrap, { home: true }), kind: home.name, id: PLACEHOLDER_ID, home: true }, templateFor(bootstrap, { home: true }), 'the home template');
  // The fallback: every kind a record template leaves unbound opens `entity`.
  const unbound = [...read.manifest.kinds.keys()].sort(byCodePoint).filter((kind) => !templates.records.has(kind));
  if (unbound.length > 0 && !byName.has('entity')) {
    findings.push({ file: 'templates/entity.yaml', line: 1, path: '', message: 'the base template "entity" is missing: a kind without a record template opens it' });
  }
  for (const kind of unbound) check({ kind, id: PLACEHOLDER_ID }, 'entity', `the kind "${kind}" opens the base entity template`);
  // A template bound to no kind or entity is a page of its own at `/p/<name>` (the fill page, one run): it is checked
  // with a placeholder for each variable it declares, so a command page broken at start is refused like any other.
  const named = new Set<string>([...templates.records.values(), ...templates.own.values(), templates.catalogue, 'entity', templateFor(bootstrap, { home: true })]);
  for (const file of files) {
    if (named.has(file.name)) continue;
    // The sections a template holds are the ones it reads after its inheritance: an intermediate template that only
    // changes how a section it inherits is drawn states no section of its own, and it is no page of its own either —
    // the pages that extend it are checked where they are bound (madarch-47vw.20).
    const held = resolveTemplate(file.name, byName).resolved?.sections ?? file.sections;
    // A template whose section reads a subject is a page of an entity, not a page of `/p/<name>`; the base pages
    // (`entity`, `text`, `catalogue-entity`) are checked through the kinds and the catalogue above.
    if (held.some((section) => section.on !== 'root' && (section.query ?? '').trim() !== '')) continue;
    check({ template: file.name }, file.name, `the template page "/p/${file.name}"`);
  }
  // One finding per line and message: a base template used by a hundred kinds says each thing once.
  const seen = new Set<string>();
  return findings.filter((one) => {
    const key = `${one.file}\u0000${String(one.line)}\u0000${one.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

