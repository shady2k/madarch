/**
 * A product's page templates as files (decision 0036, section 6): every file under the product's `templates/`, its
 * sections, and the resolution of `extends` into one ordered page whose sections carry the component they name.
 *
 * The file's name is the template's name (`templates/entity.yaml` is `entity`), the YAML is judged against the schema
 * of section 6, and a section's parameters are judged by its component's schema of section 7 — every refusal names the
 * file and the line. Inheritance is resolved here once, so the server (which validates at start) and the app (which
 * composes a page) order a page's sections by one rule.
 */
import { extname } from 'node:path';
import { getNamedType, isCompositeType, Kind, parse, print, visit, type DefinitionNode, type FieldNode, type GraphQLNamedType, type GraphQLSchema, type InlineFragmentNode, type SelectionSetNode, type ValueNode } from 'graphql';
import { isMap, isScalar, isSeq, parseDocument, type Node, type Pair } from 'yaml';
import { byCodePoint } from '../model/order.js';
import { COMPONENT_SCHEMAS, TEMPLATE_SCHEMA, parametersSchema, type ComponentName } from './schema.js';
import { validateNode, type TemplateFinding } from './validate.js';

/** A text a template states in the interface languages. */
export interface LocalizedText {
  readonly [language: string]: string | undefined;
}

/** One section of a template file, as read. */
export interface PageSection {
  readonly id: string;
  readonly component: ComponentName;
  readonly on: 'subject' | 'root';
  readonly title?: LocalizedText;
  readonly roles?: { readonly show?: readonly string[]; readonly open?: readonly string[] };
  readonly after?: string;
  readonly replace: boolean;
  /**
   * The section stands on the page behind a press on the first screen, whatever the reader's role (madarch-47vw.20): the
   * secondary layer a page names for what a reader asks for only after the page's own answer — a raw field dump, the
   * graph's own relation lists. The title is the press, and nothing is dropped.
   */
  readonly collapsed?: boolean;
  readonly query?: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** The 1-based line the section starts on, for a refusal that names the section. */
  readonly line: number;
  /**
   * The template file the section stands in: it stays the section's own file when a template that extends it changes how
   * the section is drawn, so a refusal of the query names the file the query is written in, not its heir's
   * (madarch-47vw.20).
   */
  readonly file?: string;
}

/**
 * What a template says of a section it inherits without restating it (madarch-47vw.20): the section keeps the component,
 * the query and the parameters it inherited, and only how it is drawn changes. A template that states no `component`
 * changes the section its `id` names, so a page that draws a field cleanly can put the graph's own dump behind a press
 * without copying the query it would drift from.
 */
export interface SectionModifier {
  readonly id: string;
  readonly title?: LocalizedText;
  readonly roles?: { readonly show?: readonly string[]; readonly open?: readonly string[] };
  readonly collapsed?: boolean;
  /** Where the changed section stands on the page: after the section this names, against the page as it stands. */
  readonly after?: string;
  /** The 1-based line the modifier starts on, for a refusal that names the section. */
  readonly line: number;
}

/** A variable a template declares (section 6). */
export interface TemplateVariable {
  readonly type: string;
  readonly required?: boolean;
  readonly default?: unknown;
}

/** Where a page's own way into its entity's journal stands. */
export type JournalLinkPlace = 'top' | 'bottom' | 'none';

/** One template file, as read from the product. */
export interface TemplateFile {
  readonly name: string;
  readonly file: string;
  readonly extends?: string;
  /** The kinds whose records open this template (the bootstrap's `recordTemplates`). */
  readonly records: readonly string[];
  /** The entities that open this template by their own id (the bootstrap's `ownTemplates`). */
  readonly entities: readonly string[];
  /** The kinds whose catalogue entry opens this template (the bootstrap's `ownTemplates`, by that entry's id). */
  readonly catalogue: readonly string[];
  /** Where the page's own way into the entity's journal stands, when the template states it. */
  readonly journalLink?: JournalLinkPlace;
  readonly variables: Readonly<Record<string, TemplateVariable>>;
  readonly sections: readonly PageSection[];
  readonly exclusions?: readonly { readonly id: string; readonly line: number }[];
  /** The inherited sections this file changes without restating them, in the order it states them. */
  readonly modifiers: readonly SectionModifier[];
}

/** A template file read whole, or the findings that refuse it. */
export interface TemplateRead {
  readonly template?: TemplateFile;
  readonly findings: readonly TemplateFinding[];
}

/**
 * The role that stands for every role at once, as the reader's own settings name it (`/api/settings`, decision 0031): a
 * section whose `roles.show` holds it opens for every reader, and a page composed without a role opens as that reader.
 */
export const EVERY_ROLE = 'everything';

/** The reader who chose every role at once (decision 0031): it is not a role of the product, and opens every section. */

function asRecord(node: unknown): Pair<unknown, unknown>[] {
  return isMap(node as Node) ? ((node as { items: Pair<unknown, unknown>[] }).items) : [];
}

function nodeValue(node: Node | null | undefined): unknown {
  if (node === null || node === undefined) return undefined;
  return (node as { toJSON?: () => unknown }).toJSON?.() ?? (isScalar(node) ? node.value : undefined);
}

function childOf(node: unknown, key: string): Node | undefined {
  for (const pair of asRecord(node)) {
    if (isScalar(pair.key) && String((pair.key as { value: unknown }).value) === key) return (pair.value ?? undefined) as Node | undefined;
  }
  return undefined;
}

/**
 * The schema of a component the product names, or undefined for a name no component carries: an inherited name
 * (`constructor`, `toString`) is no component, and reading its schema would throw before the template's own findings
 * reach the reader (ALX-2621, finding 2).
 */
function schemaOf(component: string): (typeof COMPONENT_SCHEMAS)[ComponentName] | undefined {
  if (!(Object.keys(COMPONENT_SCHEMAS) as string[]).includes(component)) return undefined;
  return COMPONENT_SCHEMAS[component as ComponentName];
}

/** A parameter a component's schema declares, or undefined for a component or a parameter it does not take. */
function componentParam(component: string, name: string): unknown {
  return schemaOf(component)?.parameters[name];
}

/**
 * A table cell drawn as a link to the source it cites names the repository kind that source belongs to: without it the app
 * holds the cell's assertions and no address, so it would draw a claim's JSON where a reader expects the source. The
 * template is refused where the column states its format (ALX-3074).
 */
function sourceLinkFindings(paramsNode: Node | undefined, component: string, id: string, sectionAt: number, text: string, file: string): TemplateFinding[] {
  if (component !== 'table') return [];
  const columnsNode = childOf(paramsNode, 'columns');
  if (!isSeq(columnsNode)) return [];
  const findings: TemplateFinding[] = [];
  columnsNode.items.forEach((column, columnAt) => {
    const columnNode = column as Node;
    if (!isMap(columnNode) || nodeValue(childOf(columnNode, 'format')) !== 'source-link' || childOf(columnNode, 'sourceRepository') !== undefined) return;
    findings.push({
      file,
      line: lineOfText(text, childOf(columnNode, 'format') ?? columnNode),
      path: `sections.${id === '' ? String(sectionAt) : id}.params.columns.${String(columnAt)}.format`,
      message: 'a column drawing format "source-link" states no sourceRepository: the cell links the source its assertions cite, and the repository kind is what finds that source in the entity\'s trail',
    });
  });
  return findings;
}

/** The 1-based line a node starts on. */
function lineOfText(text: string, node: Node | null | undefined): number {
  let line = 1;
  const limit = node?.range?.[0] ?? 0;
  for (let at = 0; at < limit && at < text.length; at += 1) if (text.charCodeAt(at) === 10) line += 1;
  return line;
}

function stringsOf(node: unknown): string[] {
  return Array.isArray(node) ? node.filter((one): one is string => typeof one === 'string') : [];
}

/**
 * A title's words in the language the reader reads, else English, else any language it states — and never a translation of
 * spaces (ALX-2806, finding 4): the one selection the template's validation, the page's composition and the disclosure's
 * rendering make, so a title one of them reads is a title every one of them reads, and a blank translation falls back to
 * the words beside it instead of drawing an unnamed press.
 */
export function titleIn(title: LocalizedText | undefined, language: string): string | undefined {
  if (title === undefined) return undefined;
  const words = (one: string | undefined): string | undefined => (typeof one === 'string' && one.trim() !== '' ? one : undefined);
  return words(title[language]) ?? words(title['en']) ?? Object.values(title).find((one) => words(one) !== undefined);
}

/**
 * Whether a title holds a word a reader can read a press under: a title of no language, or one whose every word is blank,
 * is no word at all (madarch-47vw.20). It reads the same nonblank selection the page draws with (ALX-2806, finding 4).
 */
export function holdsTitle(title: LocalizedText | undefined): boolean {
  return title !== undefined && Object.keys(title).some((language) => titleIn(title, language) !== undefined);
}

/**
 * Reads one template's text. `name` is the first finding's name and the template's own when the file states none; the
 * file's name decides the template (`templates/code.file.yaml` is the template `code.file`).
 */
export function readTemplate(text: string, options: { readonly name: string; readonly file?: string }): TemplateRead {
  const file = options.file ?? `templates/${options.name}.yaml`;
  const document = parseDocument(text, { keepSourceTokens: false });
  const findings: TemplateFinding[] = [];
  for (const error of document.errors) {
    const at = error.linePos?.[0];
    findings.push({ file, line: at?.line ?? 1, path: '', message: error.message });
  }
  if (findings.length > 0 || document.contents === null) {
    if (findings.length === 0) findings.push({ file, line: 1, path: '', message: 'the template file is empty' });
    return { findings };
  }
  const root = document.contents as Node;
  findings.push(...validateNode(text, root, TEMPLATE_SCHEMA, file, document));
  // The declared template's name is the file's: two spellings of one template would serve two pages.
  const stated = childOf(root, 'template');
  if (isScalar(stated) && String(stated.value) !== options.name) {
    findings.push({ file, line: lineOfText(text, stated), path: 'template', message: `the template names itself "${String(stated.value)}"; a template is its file's name, "${options.name}"` });
  }
  const sections: PageSection[] = [];
  const modifiers: SectionModifier[] = [];
  const sectionNodes = childOf(root, 'sections');
  if (sectionNodes !== undefined && isSeq(sectionNodes)) {
    sectionNodes.items.forEach((item, at) => {
      const sectionNode = item as Node;
      const componentNode = childOf(sectionNode, 'component');
      const component = isScalar(componentNode) ? String(componentNode.value) : '';
      const idNode = childOf(sectionNode, 'id');
      const id = isScalar(idNode) ? String(idNode.value) : '';
      // A section that states no component changes an inherited one (madarch-47vw.20): it states how that section is
      // drawn and never what it asks, since the ask it would restate is the one it inherits.
      if (component === '' && componentNode === undefined) {
        const stated = ['query', 'params', 'on', 'replace'].filter((key) => childOf(sectionNode, key) !== undefined);
        if (stated.length > 0) {
          findings.push({
            file,
            line: lineOfText(text, sectionNode),
            path: `sections.${id === '' ? String(at) : id}`,
            message: `the section "${id}" states no component, so it only changes a section it inherits: it may state title, roles, collapsed and after, and it states ${stated.join(', ')}, which the section it changes already says`,
          });
        }
        const collapsedNode = childOf(sectionNode, 'collapsed');
        const rolesNode = childOf(sectionNode, 'roles');
        const titleNode = childOf(sectionNode, 'title');
        const afterNode = childOf(sectionNode, 'after');
        modifiers.push({
          id,
          ...(titleNode === undefined ? {} : { title: nodeValue(titleNode) as LocalizedText }),
          ...(rolesNode === undefined ? {} : { roles: nodeValue(rolesNode) as { show?: string[]; open?: string[] } }),
          ...(isScalar(collapsedNode) ? { collapsed: collapsedNode.value === true } : {}),
          ...(isScalar(afterNode) ? { after: String(afterNode.value) } : {}),
          line: lineOfText(text, sectionNode),
        });
        return;
      }
      // The component's own parameters, judged at the node that holds them: a key the component does not take is a finding on that key.
      const paramsNode = childOf(sectionNode, 'params');
      if (paramsNode !== undefined && schemaOf(component) !== undefined) {
        findings.push(...validateNode(text, paramsNode, parametersSchema(component as ComponentName), file, document, `sections.${id === '' ? String(at) : id}.params`));
      }
      // A section that states no params at all cannot answer a component that takes a required one, and the shape a
      // component insists on (`oneOf`) is nothing an empty parameter list satisfies (ALX-3037).
      const componentSchema = schemaOf(component);
      if (paramsNode === undefined && componentSchema !== undefined) {
        const asked = [...componentSchema.required];
        const shapes = parametersSchema(component as ComponentName)['oneOf'];
        const named = Array.isArray(shapes)
          ? (shapes as Record<string, unknown>[]).map((shape) => (Array.isArray(shape['required']) ? (shape['required'] as string[]).join(' and ') : '')).filter((one) => one !== '')
          : [];
        if (asked.length > 0 || named.length > 0) {
          const takes = [...asked, ...named].join(', or ');
          findings.push({
            file,
            line: lineOfText(text, sectionNode),
            path: `sections.${id === '' ? String(at) : id}`,
            message: `the section states no params, and ${component} answers only with ${takes}`,
          });
        }
      }
      const queryNode = childOf(sectionNode, 'query');
      // The command components (`fill`, `run`) and the page's own chrome (`tabs`, `search`, and a header whose title the
      // template states) read no graph data: their sections answer the page without a query.
      const queryFree = ['tabs', 'search', 'run', 'header', 'source-page', 'kinds', 'catalogue', 'prepare', 'runs', 'first-run', 'problem-actions', 'settings-form', 'sources', 'product-overview', 'repositories', 'logs'].includes(component);
      // A section that draws no data says what its reader sees instead: its `emptyText` is the honest sentence of a list
      // the graph does not answer yet. Without one the section is a stub, drawn over nothing (ALX-2610, flow C).
      // The sentence is honest only where the component draws it: a query-free section of a component that draws nothing
      // without an answer (a relation list with no rows is no relation) would stand empty, so the form is refused
      // (ALX-2621, finding 6).
      const emptyStated = childOf(paramsNode, 'emptyText') !== undefined && componentParam(component, 'emptyText') !== undefined;
      const drawsEmpty = schemaOf(component)?.drawsEmptyWithoutQuery === true;
      const honestEmpty = emptyStated && drawsEmpty;
      if ((isScalar(queryNode) ? String(queryNode.value).trim() : '') === '' && !queryFree && !honestEmpty) {
        findings.push({
          file,
          line: lineOfText(text, sectionNode),
          path: `sections.${id === '' ? String(at) : id}`,
          message: emptyStated
            ? `the section "${id}" draws the ${component} component and states no query: that component draws no sentence of its own without an answer, so the section would hold nothing; its data is the graph's answer to its query`
            : `the section "${id}" draws the ${component} component and states no query: a section's data is the graph's answer to its query, and a section that holds nothing yet states the emptyText its reader sees`,
        });
      }
      const onNode = childOf(sectionNode, 'on');
      const on = isScalar(onNode) && onNode.value === 'root' ? 'root' : 'subject';
      findings.push(...sourceLinkFindings(paramsNode, component, id, at, text, file));
      if (component === 'diagram' && nodeValue(childOf(paramsNode, 'variant')) === 'erd' &&
        (nodeValue(childOf(paramsNode, 'renderer')) !== 'archify' || on !== 'root')) {
        findings.push({
          file,
          line: lineOfText(text, sectionNode),
          path: `sections.${id}.params`,
          message: 'an ERD diagram requires the archify renderer and a root projection query',
        });
      }
      const replaceNode = childOf(sectionNode, 'replace');
      const afterNode = childOf(sectionNode, 'after');
      const rolesNode = childOf(sectionNode, 'roles');
      const titleNode = childOf(sectionNode, 'title');
      const collapsedNode = childOf(sectionNode, 'collapsed');
      const title = titleNode === undefined ? undefined : nodeValue(titleNode) as LocalizedText;
      const collapsed = isScalar(collapsedNode) && collapsedNode.value === true;
      // A press is the title a reader reads before the content behind it: a section that states nothing to press has no
      // word to stand under, so the app would draw it open and the template would have asked for something else
      // (madarch-47vw.20).
      if (collapsed && !holdsTitle(title)) {
        findings.push({
          file,
          line: lineOfText(text, sectionNode),
          path: `sections.${id === '' ? String(at) : id}`,
          message: `the section "${id}" stands behind a press and states no title: a press is the title a reader reads it under, so a section a page puts behind a press states the words of its press`,
        });
      }
      sections.push({
        id,
        component: component as ComponentName,
        on,
        ...(title === undefined ? {} : { title }),
        ...(rolesNode === undefined ? {} : { roles: nodeValue(rolesNode) as { show?: string[]; open?: string[] } }),
        ...(isScalar(afterNode) ? { after: String(afterNode.value) } : {}),
        replace: isScalar(replaceNode) ? replaceNode.value === true : false,
        ...(collapsed ? { collapsed: true } : {}),
        ...(isScalar(queryNode) ? { query: String(queryNode.value) } : {}),
        params: (nodeValue(paramsNode) ?? {}) as Record<string, unknown>,
        line: lineOfText(text, sectionNode),
        file,
      });
    });
  }
  if (findings.length > 0) return { findings };
  const variablesNode = childOf(root, 'variables');
  const journalLinkNode = childOf(root, 'journal-link');
  const exclude = childOf(root, 'excludeSections');
  const exclusions = isSeq(exclude) ? exclude.items.flatMap(item => isScalar(item) && typeof item.value === 'string'
    ? [{ id: item.value, line: lineOfText(text, item) }] : []) : [];
  return {
    findings,
    template: {
      name: options.name,
      file,
      ...(isScalar(childOf(root, 'extends')) ? { extends: String((childOf(root, 'extends') as { value: unknown }).value) } : {}),
      records: stringsOf(nodeValue(childOf(root, 'records'))),
      entities: stringsOf(nodeValue(childOf(root, 'entities'))),
      catalogue: stringsOf(nodeValue(childOf(root, 'catalogue'))),
      ...(isScalar(journalLinkNode) ? { journalLink: String(journalLinkNode.value) as JournalLinkPlace } : {}),
      variables: (nodeValue(variablesNode) ?? {}) as Record<string, TemplateVariable>,
      sections,
      modifiers,
      ...(exclusions.length === 0 ? {} : { exclusions }),
    },
  };
}

/** The template a page opens with and the sections it draws, after inheritance. */
export interface ResolvedTemplate {
  readonly name: string;
  readonly sections: readonly PageSection[];
  readonly variables: Readonly<Record<string, TemplateVariable>>;
  /** Where the page's own way into its entity's journal stands: at the top unless a template of the chain says otherwise. */
  readonly journalLink: JournalLinkPlace;
}

/** Resolves a template's inheritance: the base's sections first, then `after` and `replace` as the section states them. */
export function resolveTemplate(name: string, templates: ReadonlyMap<string, TemplateFile>): { resolved?: ResolvedTemplate; findings: TemplateFinding[] } {
  const findings: TemplateFinding[] = [];
  const chain: TemplateFile[] = [];
  const seen = new Set<string>();
  let cursor: TemplateFile | undefined = templates.get(name);
  if (cursor === undefined) {
    return { findings: [{ file: 'templates', line: 1, path: '', message: `no template is called "${name}": the product's templates are ${[...templates.keys()].sort(byCodePoint).join(', ') || 'none'}` }] };
  }
  while (cursor !== undefined) {
    if (seen.has(cursor.name)) {
      findings.push({ file: cursor.file, line: 1, path: 'extends', message: `the templates ${[...seen, cursor.name].join(' extends ')} form a cycle` });
      return { findings };
    }
    seen.add(cursor.name);
    chain.unshift(cursor);
    if (cursor.extends === undefined) break;
    const base = templates.get(cursor.extends);
    if (base === undefined) {
      findings.push({ file: cursor.file, line: 1, path: 'extends', message: `${cursor.name} extends "${cursor.extends}", and the product holds no such template` });
      return { findings };
    }
    cursor = base;
  }
  let ordered: PageSection[] = [...chain[0]!.sections];
  let variables: Record<string, TemplateVariable> = { ...chain[0]!.variables };
  let journalLink: JournalLinkPlace = 'top';
  for (const template of chain) if (template.journalLink !== undefined) journalLink = template.journalLink;
  // What a template changes of a section it holds, after its own sections stand: the section keeps its component, query
  // and parameters, and the words, the press or the place the template states replace only those. A template that extends
  // nothing holds only its own sections, so a change of a section it does not state is refused rather than skipped.
  const change = (template: TemplateFile): void => {
    for (const modifier of template.modifiers) {
      const at = ordered.findIndex((one) => one.id === modifier.id);
      if (at < 0) {
        findings.push({ file: template.file, line: modifier.line, path: `sections.${modifier.id}`, message: `the section "${modifier.id}" states no component, and neither template ${template.name} extends nor ${template.name} itself holds a section to change` });
        continue;
      }
      const held = ordered[at]!;
      const changed: PageSection = {
        ...held,
        ...(modifier.title === undefined ? {} : { title: modifier.title }),
        ...(modifier.roles === undefined ? {} : { roles: modifier.roles }),
        ...(modifier.collapsed === undefined ? {} : { collapsed: modifier.collapsed }),
        ...(modifier.after === undefined ? {} : { after: modifier.after }),
      };
      if (changed.collapsed === true && !holdsTitle(changed.title)) {
        findings.push({ file: template.file, line: modifier.line, path: `sections.${modifier.id}`, message: `the section "${modifier.id}" stands behind a press and states no title: a press is the title a reader reads it under, so a section a page puts behind a press states the words of its press` });
      }
      const rest = [...ordered.slice(0, at), ...ordered.slice(at + 1)];
      if (modifier.after === undefined) {
        ordered = [...ordered.slice(0, at), changed, ...ordered.slice(at + 1)];
        continue;
      }
      const anchor = rest.findIndex((one) => one.id === modifier.after);
      if (anchor < 0) {
        findings.push({ file: template.file, line: modifier.line, path: `sections.${modifier.id}`, message: `the section "${modifier.id}" is placed after "${modifier.after}", which the page does not hold` });
        ordered = [...ordered.slice(0, at), changed, ...ordered.slice(at + 1)];
        continue;
      }
      ordered = [...rest.slice(0, anchor + 1), changed, ...rest.slice(anchor + 1)];
    }
  };
  const exclude = (template: TemplateFile): void => {
    for (const { id, line } of template.exclusions ?? []) {
      const at = template.extends === undefined ? -1 : ordered.findIndex(section => section.id === id);
      if (at < 0) {
        findings.push({ file: template.file, line, path: 'excludeSections', message: `the template excludes "${id}", which it does not inherit` });
      } else {
        ordered.splice(at, 1);
      }
    }
  };
  exclude(chain[0]!);
  change(chain[0]!);
  for (const template of chain.slice(1)) {
    exclude(template);
    variables = { ...variables, ...template.variables };
    for (const section of template.sections) {
      const at = ordered.findIndex((one) => one.id === section.id);
      if (section.replace) {
        if (at < 0) {
          findings.push({ file: template.file, line: section.line, path: `sections.${section.id}`, message: `the section "${section.id}" replaces an inherited section, and no template ${template.name} extends holds one` });
          continue;
        }
        ordered = [...ordered.slice(0, at), section, ...ordered.slice(at + 1)];
        continue;
      }
      if (section.after !== undefined) {
        const anchor = ordered.findIndex((one) => one.id === section.after);
        if (anchor < 0) {
          findings.push({ file: template.file, line: section.line, path: `sections.${section.id}`, message: `the section "${section.id}" is placed after "${section.after}", which the page does not hold` });
          continue;
        }
        ordered = [...ordered.slice(0, anchor + 1), section, ...ordered.slice(anchor + 1)];
        continue;
      }
      // A section with no `after` is appended to the page it inherits.
      ordered = [...ordered, section];
    }
    change(template);
  }
  const ids = new Map<string, PageSection>();
  for (const section of ordered) {
    const held = ids.get(section.id);
    if (held !== undefined) {
      findings.push({ file: templates.get(name)!.file, line: section.line, path: `sections.${section.id}`, message: `two sections are called "${section.id}": a page's section ids are unique after inheritance (the first stands at line ${String(held.line)})` });
      continue;
    }
    ids.set(section.id, section);
  }
  if (findings.length > 0) return { findings };
  return { findings, resolved: { name, sections: ordered, variables, journalLink } };
}

/**
 * Upgrade the previous stock catalogue binding before parsing the effective published template: a section that stands in
 * the body by the given id and component, with neither a query nor an `on`, gains the root selection the stock body
 * states. Every other byte of the body stays, and a section its product already bound to the graph — a query of its own,
 * or a placement on the subject — is left exactly as its author wrote it.
 */
export function upgradeLegacyCatalogue(body: string, name: string, section: { readonly id: string; readonly component: string; readonly query: string }): string {
  const doc = parseDocument(body);
  if (doc.errors.length > 0 || !isMap(doc.contents) || doc.get('template') !== name) return body;
  const sections = doc.get('sections');
  if (!isSeq(sections)) return body;
  const held = sections.items.find(item => isMap(item) && item.get('id') === section.id && item.get('component') === section.component);
  if (!isMap(held)) return body;
  if (typeof held.get('query') === 'string' && String(held.get('query')).trim() !== '') return body;
  if (held.get('on') !== undefined) return body;
  held.set('on', 'root');
  held.set('query', section.query);
  return doc.toString();
}

/**
 * Whether a template's query asks a root field of that name, read by the parser the composer uses: the engine reads a
 * query as a syntax tree and never by a pattern over its text.
 */
function asksField(query: string, name: string): boolean {
  let definition: DefinitionNode | undefined;
  try {
    definition = parse(`{ ${query} }`).definitions[0];
  } catch {
    return false;
  }
  if (definition === undefined || definition.kind !== Kind.OPERATION_DEFINITION) return false;
  const asks = (set: SelectionSetNode): boolean => set.selections.some((selection) => selection.kind === Kind.FIELD
    ? selection.name.value === name || (selection.selectionSet !== undefined && asks(selection.selectionSet))
    : selection.kind === Kind.INLINE_FRAGMENT && asks(selection.selectionSet));
  return asks(definition.selectionSet);
}

/**
 * Upgrade the previous stock catalogue header (ALX-3088): that header named the page by the home entity's label — the
 * product's own name — and read it in a query of its own, so the entity catalogue stood under the product's name instead
 * of its own heading. The page now takes its heading and its trail from the template, and its trail starts at the
 * product's own page; the stock header loses its query and gains that first stop. A header its author changed, one that
 * reads another field, and every other byte of the body keep exactly what their author wrote.
 */
export function upgradeLegacyCatalogueHeader(body: string, name: string): string {
  const doc = parseDocument(body);
  if (doc.errors.length > 0 || !isMap(doc.contents) || doc.get('template') !== name) return body;
  const sections = doc.get('sections');
  if (!isSeq(sections)) return body;
  const held = sections.items.find(item => isMap(item) && item.get('id') === 'header' && item.get('component') === 'header');
  if (!isMap(held)) return body;
  const query = held.get('query');
  const params = held.get('params');
  if (typeof query !== 'string' || !asksField(query, 'home')) return body;
  if (!isMap(params) || params.get('titlePath') !== 'label' || params.items.length !== 1) return body;
  held.delete('query');
  held.delete('on');
  held.set('params', { productCrumb: true });
  return doc.toString();
}

/** Bind the previously shipped results section to the same search as newly created products. */
export function upgradeLegacySearch(body: string, name: string): string {
  if (name !== 'search') return body;
  const doc = parseDocument(body);
  if (doc.errors.length > 0 || !isMap(doc.contents) || doc.get('template') !== name) return body;
  const sections = doc.get('sections');
  if (!isSeq(sections)) return body;
  const results = sections.items.find(item => isMap(item) && item.get('id') === 'results' && item.get('component') === 'search');
  if (!isMap(results)) return body;
  const query = results.get('query');
  if (typeof query !== 'string' || !asksField(query, 'searchGroups')) return body;
  results.delete('query');
  const params = results.get('params');
  if (isMap(params)) params.set('results', true);
  else results.set('params', { results: true });
  return doc.toString();
}

/** Upgrade the previous stock binding before parsing the effective published template. */
export function upgradeLegacyDiagram(body: string, name: string, upgradeQuery: (query: string) => string): string {
  const doc = parseDocument(body);
  if (doc.errors.length > 0 || !isMap(doc.contents) || doc.get('template') !== name) return body;
  const sections = doc.get('sections');
  if (!isSeq(sections)) return body;
  const old = sections.items.find(item => isMap(item) && item.get('id') === 'diagram' && item.get('component') === 'entity-relations');
  if (!isMap(old)) return body;
  const oldQuery = old.get('query');
  if (typeof oldQuery === 'string') old.set('query', upgradeQuery(oldQuery));
  old.set('component', 'diagram');
  if (old.get('replace') === true && doc.has('extends')) {
    const exclusions = doc.get('excludeSections');
    if (exclusions === undefined) doc.set('excludeSections', ['diagram']);
    else if (isSeq(exclusions) && !exclusions.has('diagram')) exclusions.add('diagram');
    old.delete('replace');
    if (!old.has('after') && sections.items.some(item => isMap(item) && item.get('id') === 'facts')) old.set('after', 'facts');
  }
  const params = old.get('params');
  if (isMap(params)) {
    for (const key of ['projection', 'fieldMarks', 'outgoingMark', 'edgeGroupPath', 'edgePositionPath']) params.delete(key);
    params.set('renderer', 'archify');
    params.set('variant', 'erd');
  } else if (params === undefined) {
    old.set('params', { renderer: 'archify', variant: 'erd' });
  }
  return doc.toString();
}

/**
 * Remove a set of record kind bindings from an in-memory stock template copy when the template does not carry custom
 * hierarchy sections of its own (ALX-4533). Keeps the original YAML formatting intact.
 */
export function stripTemplateRecords(body: string, name: string, kinds: ReadonlySet<string>): string {
  if (kinds.size === 0 || body.includes('relatedHierarchy')) return body;
  const doc = parseDocument(body, { keepSourceTokens: true });
  if (doc.errors.length > 0 || !isMap(doc.contents) || doc.get('template') !== name) return body;
  const records = doc.get('records', true);
  if (!isSeq(records)) return body;
  let removed = false;
  for (let i = records.items.length - 1; i >= 0; i -= 1) {
    const item = records.items[i];
    if (isScalar(item) && typeof item.value === 'string' && kinds.has(item.value)) {
      records.items.splice(i, 1);
      removed = true;
    }
  }
  return removed ? doc.toString() : body;
}

function selectionSetSupported(
  selectionSet: SelectionSetNode | undefined,
  currentType: GraphQLNamedType | undefined,
  schema: GraphQLSchema,
  supportedTypeNames: ReadonlySet<string>,
): boolean {
  if (selectionSet === undefined) return true;
  if (currentType === undefined || !isCompositeType(currentType)) return false;
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const fieldName = selection.name.value;
      if (fieldName === '__typename') continue;
      if (!('getFields' in currentType)) return false;
      const fieldDef = currentType.getFields()[fieldName];
      if (fieldDef === undefined) return false;
      if (selection.selectionSet !== undefined && !selectionSetSupported(selection.selectionSet, getNamedType(fieldDef.type), schema, supportedTypeNames)) {
        return false;
      }
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      let targetType: GraphQLNamedType | undefined = currentType;
      const typeName = selection.typeCondition?.name.value;
      if (typeName !== undefined) {
        if (typeName !== 'Entity' && !supportedTypeNames.has(typeName)) return false;
        targetType = schema.getType(typeName);
        if (targetType === undefined) return false;
      }
      if (!selectionSetSupported(selection.selectionSet, targetType, schema, supportedTypeNames)) return false;
    }
  }
  return true;
}

/**
 * Drop optional sections from a synthesized stock template whose `related(...)` edge/kind filter, inline GraphQL
 * fragment, or nested field selections require schema types, fields, or edges that the active product manifest omits.
 */

/**
 * Prepend catalog-declared hierarchy steps (e.g. `work-queue.edges.hierarchy` or `behaviour: hierarchy` edges)
 * into any `relatedHierarchy` query in memory so products with renamed hierarchy relations keep working without
 * expanding the GraphQL contract or modifying template files on disk (ALX-4546).
 */
export function injectCatalogHierarchySteps(
  body: string,
  catalogSteps: readonly { readonly edge: string; readonly direction: 'IN' | 'OUT' }[],
): string {
  if (catalogSteps.length === 0 || !body.includes('relatedHierarchy')) return body;
  const doc = parseDocument(body, { keepSourceTokens: true });
  if (doc.errors.length > 0 || !isMap(doc.contents)) return body;
  const sections = doc.get('sections', true);
  if (!isSeq(sections)) return body;
  let changed = false;
  for (const section of sections.items) {
    if (!isMap(section)) continue;
    const query = section.get('query');
    if (typeof query !== 'string' || !query.includes('relatedHierarchy')) continue;
    try {
      const parsed = parse(`query Check { ${query} }`);
      let rewritten = false;
      const updated = visit(parsed, {
        Field(node: FieldNode) {
          if (node.name.value !== 'relatedHierarchy') return;
          const stepsArg = node.arguments?.find((arg) => arg.name.value === 'steps');
          if (stepsArg?.value.kind !== Kind.LIST) return;
          const existing = new Set<string>();
          for (const item of stepsArg.value.values) {
            if (item.kind !== Kind.OBJECT) continue;
            const edgeVal = item.fields.find((f) => f.name.value === 'edge')?.value;
            const dirVal = item.fields.find((f) => f.name.value === 'direction')?.value;
            if (edgeVal?.kind === Kind.STRING && dirVal?.kind === Kind.ENUM) {
              existing.add(`${edgeVal.value}\u0000${dirVal.value}`);
            }
          }
          const additions: ValueNode[] = [];
          for (const step of catalogSteps) {
            const key = `${step.edge}\u0000${step.direction}`;
            if (existing.has(key)) continue;
            existing.add(key);
            additions.push({
              kind: Kind.OBJECT,
              fields: [
                { kind: Kind.OBJECT_FIELD, name: { kind: Kind.NAME, value: 'edge' }, value: { kind: Kind.STRING, value: step.edge } },
                { kind: Kind.OBJECT_FIELD, name: { kind: Kind.NAME, value: 'direction' }, value: { kind: Kind.ENUM, value: step.direction } },
                { kind: Kind.OBJECT_FIELD, name: { kind: Kind.NAME, value: 'optional' }, value: { kind: Kind.BOOLEAN, value: true } },
              ],
            });
          }
          if (additions.length === 0) return;
          rewritten = true;
          const stepsList = stepsArg.value;
          const nextArgs = node.arguments!.map((arg) => arg.name.value === 'steps'
            ? { ...arg, value: { ...stepsList, values: [...additions, ...stepsList.values] } }
            : arg);
          return { ...node, arguments: nextArgs };
        },
      });
      if (rewritten) {
        const op = updated.definitions[0];
        if (op?.kind === Kind.OPERATION_DEFINITION) {
          const inner = op.selectionSet.selections.map((sel) => print(sel)).join('\n');
          section.set('query', `${inner}\n`);
          changed = true;
        }
      }
    } catch {
      continue;
    }
  }
  return changed ? doc.toString() : body;
}

export function pruneUnsupportedStockSections(
  body: string,
  supportedKinds: ReadonlySet<string>,
  supportedTypeNames: ReadonlySet<string>,
  supportedEdges: ReadonlySet<string>,
  schema?: GraphQLSchema,
): string {
  const doc = parseDocument(body, { keepSourceTokens: true });
  if (doc.errors.length > 0 || !isMap(doc.contents)) return body;
  const sections = doc.get('sections', true);
  if (!isSeq(sections)) return body;
  let changed = false;
  for (let i = sections.items.length - 1; i >= 0; i -= 1) {
    const section = sections.items[i];
    if (!isMap(section)) continue;
    const query = section.get('query');
    if (typeof query !== 'string' || query.trim() === '') continue;
    const onRoot = section.get('on') === 'root';
    let supported = true;
    try {
      const parsed = parse(`query Check { ${query} }`);
      visit(parsed, {
        InlineFragment(node: InlineFragmentNode) {
          const typeName = node.typeCondition?.name.value;
          if (typeName !== undefined && typeName !== 'Entity' && !supportedTypeNames.has(typeName)) {
            supported = false;
          }
        },
        Field(node: FieldNode) {
          if (node.name.value !== 'related') return;
          const edgeArg = node.arguments?.find((arg) => arg.name.value === 'edge')?.value;
          if (edgeArg?.kind === 'StringValue' && !supportedEdges.has(edgeArg.value)) {
            supported = false;
          }
          const kindsArg = node.arguments?.find((arg) => arg.name.value === 'kinds')?.value;
          if (kindsArg?.kind === 'ListValue') {
            for (const entry of kindsArg.values) {
              if (entry.kind === 'StringValue' && !supportedKinds.has(entry.value)) {
                supported = false;
              }
            }
          }
        },
      });
      if (supported && schema !== undefined) {
        const rootType = onRoot ? schema.getQueryType() : schema.getType('Entity');
        const op = parsed.definitions[0];
        if (op?.kind === Kind.OPERATION_DEFINITION) {
          supported = selectionSetSupported(op.selectionSet, rootType ?? undefined, schema, supportedTypeNames);
        }
      }
    } catch {
      supported = true;
    }
    if (!supported) {
      sections.items.splice(i, 1);
      changed = true;
    }
  }
  return changed ? doc.toString() : body;
}

/**
 * A section shown to the asked role: its `roles.show` names the role, names `everything`, or names nothing at all; and
 * a reader who reads as `everything` opens every section, since that role is every role at once.
 */
export function sectionShownFor(section: PageSection, role: string): boolean {
  const show = section.roles?.show;
  return show === undefined || show.length === 0 || show.includes(EVERY_ROLE) || role === EVERY_ROLE || show.includes(role);
}

/** Whether a section stands open for the reader's role: `roles.open` names the roles that find it open, `all` or none every role. */
export function sectionOpenFor(section: PageSection, role: string): boolean {
  const open = section.roles?.open;
  return open === undefined || open.length === 0 || open.includes(EVERY_ROLE) || role === EVERY_ROLE || open.includes(role);
}

/**
 * The template files a product's tree states, found in the paths below its `templates/` folder the way the publication
 * reads them (ALX-2806, finding 3): every `.yaml` and `.yml` file, a nested one included, and the template's name is its
 * path below the folder without the extension (`templates/sub/chart.yml` is the template `sub/chart`). The catalog check
 * reads a product's folder with this, so it finds the files the served page is published from.
 */
export function templatePathsBelow(paths: readonly string[], folder = 'templates'): { readonly name: string; readonly path: string }[] {
  const prefix = `${folder}/`;
  return paths
    .filter((path) => path.startsWith(prefix) && ['.yaml', '.yml'].includes(extname(path)))
    .map((path) => ({ name: path.slice(prefix.length, -extname(path).length), path }))
    .sort((left, right) => byCodePoint(left.name, right.name));
}
