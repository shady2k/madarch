/**
 * The entity catalog a product's kinds manifest holds (decision 0033, items 8
 * to 10): every kind of the product's life cycle in two levels — an area, its
 * subgroups, the kinds — with what a kind is, the standard or document it was
 * taken from, the ways it can be acquired, whether the engine can make one yet,
 * the relations it may carry and its template policy.
 *
 * The catalog is a section of `madarch/catalog.yaml` beside the kinds' pages: the
 * `catalog:` mapping declares the schema, and every kind of `kinds:` declares
 * its own row. The engine holds no area, kind or id: this module reads the
 * schema of whatever catalog the product holds and refuses a row that leaves a
 * field out, a subgroup above its bound, two kinds of one concept, a value the
 * catalog marks as an attribute declared as a kind, and an area, a subgroup, a
 * a template policy or an origin mark the manifest does not declare.
 *
 * ```yaml
 * catalog:
 *   subgroup-kind-bound: 12
 *   attributes: [version, coverage]
 *   origin-marks: [document, conversation, agent-from-graph, live-system, not-implemented]
 *   extractor-mark: extractor
 *   template-policies: [page, member, none]
 *   relations:
 *     c4.uses: { source: https://c4model.com/abstractions, labels: { en: { out: uses, in: used by } } }
 *     refines:
 * kinds:
 *   code.service:
 *     id: c4.container
 *     group: code.structure            # the subgroup; its area is the subgroup's parent
 *     definition: A deployable part of the system.
 *     sources: [https://c4model.com/abstractions]
 *     acquisition: [extractor operations]
 *     relation-constraints: { out: [c4.uses], in: [c4.contains] }
 *     template-policy: page
 * ```
 *
 * A relation named without a value is a plain verb no standard names; a
 * relation with a URL is a name the standard at that address defines.
 */

/** One problem the catalog reader finds: the file, the line, and the words a person reads. */
export interface CatalogFinding {
  file: string;
  line: number;
  message: string;
}

/**
 * One authority a concept id's prefix can have, as the catalog declares it (`catalog.concept-authorities`): what it means,
 * and whether an entry of it names the standard that defines its concepts. The engine holds no authority of its own: a
 * product that declares its own word for a local vocabulary is read the same way (ALX-3995).
 */
export interface ConceptAuthority {
  readonly name: string;
  /** What the authority says about the concepts under a prefix of it. */
  readonly description: string;
  /** Whether a prefix of this authority must name the address of the standard that defines its concepts. */
  readonly sourceRequired: boolean;
  readonly line: number;
}

/**
 * One prefix of the catalog's canonical concept ids (`catalog.concept-prefixes`): what the prefix means, who defines the
 * concepts under it, and the addresses that support them without defining them. A kind's own `sources` are such
 * supporting references; the source of definition stands here, once per prefix (ALX-3995).
 */
export interface ConceptPrefix {
  readonly prefix: string;
  readonly meaning: string;
  readonly authority: string;
  /** The address of the standard that defines the concepts of this prefix; absent where the product defines them itself. */
  readonly source?: string;
  /** The addresses that support a concept of this prefix without defining it. */
  readonly references: readonly string[];
  readonly line: number;
}

/** The schema a catalog declares about itself (`catalog:` of the manifest); every rule below reads it, none is in the engine. */
export interface CatalogSchema {
  /** The most kinds one subgroup holds (decision 0033, item 8: "about 12"). */
  readonly subgroupKindBound: number;
  /** The values the catalog marks as attributes of a kind rather than kinds of their own (item 8). */
  readonly attributes: readonly string[];
  /** The marks of how a kind comes to be, besides an extractor's (item 10). */
  readonly originMarks: readonly string[];
  /** The mark an extractor's own id follows: `extractor code`. */
  readonly extractorMark: string;
  /** The template policies a kind can declare: a page of its own, a member's row, or none. */
  readonly templatePolicies: readonly string[];
  /** The relation names the catalog knows, each with the address of the standard that defines it, or none for a plain verb. */
  readonly relations: ReadonlyMap<string, string | undefined>;
  /** The words the product gives each relation in each reading direction and language. */
  readonly relationLabels: ReadonlyMap<string, Readonly<Record<string, { readonly out: string; readonly in: string }>>>;
  /** The authorities a concept id's prefix can have, by name (ALX-3995). */
  readonly conceptAuthorities: ReadonlyMap<string, ConceptAuthority>;
  /**
   * The prefixes the catalog's canonical concept ids begin with, by prefix. A catalog that declares none keeps the
   * reading it had before the registry: every kind's id stands as it does (ALX-3995).
   */
  readonly conceptPrefixes: ReadonlyMap<string, ConceptPrefix>;
  /** The line the `catalog:` mapping stands at. */
  readonly line: number;
}

/** A kind's name in one interface language, as its catalog row carries it for the catalogue page. */
interface CatalogLabel {
  readonly one: string;
  readonly many: string;
}

/** One kind's catalog row: what it is, where it was taken from, how it is acquired, and where it stands. */
export interface CatalogEntry {
  readonly name: string;
  /** The canonical concept id: one concept has one kind, wherever its name is used. */
  readonly id: string;
  /** The area the kind's subgroup belongs to (the subgroup's parent). */
  readonly area: string;
  readonly subgroup: string;
  readonly definition: string;
  /** The addresses of the standards or documents the kind was taken from. */
  readonly sources: readonly string[];
  /** How the kind can be acquired: `extractor <id>` or one of the catalog's origin marks. */
  readonly acquisition: readonly string[];
  /** The purpose the kind's declaration names, when it names one of the manifest's purposes. */
  readonly purpose?: string;
  /** The roles the kind's declaration names as its audience, when it names any. */
  readonly audience?: readonly string[];
  readonly relationsOut: readonly string[];
  readonly relationsIn: readonly string[];
  readonly templatePolicy: string;
  readonly derivesFrom?: readonly string[];
  /**
   * The kind's name per interface language, as its declaration writes it. A language the declaration leaves out is a
   * finding of its own and stays absent here: the catalog keeps the kind and the catalogue page marks its name untranslated
   * rather than showing an English one to a reader of another language (madarch-8bdc.2.5).
   */
  readonly labels: Readonly<Record<string, CatalogLabel>>;
  /** What the kind is per interface language, from the declaration's `description`; absent where a language is missing. */
  readonly descriptions: Readonly<Record<string, string>>;
  readonly line: number;
}

/** A group as the manifest declares it, for the catalog's two-level shape. */
export interface CatalogGroup {
  readonly name: string;
  readonly parent?: string;
  readonly line: number;
}

/** Every field of a catalog row, in the order a manifest writes them. `group` is the wiki's own field and is not listed. */
const CATALOG_KIND_FIELDS = ['id', 'definition', 'sources', 'acquisition', 'relation-constraints', 'template-policy'] as const;

/** The fields a kind declares only when the manifest holds a catalog: a kind that writes one of them without one is a finding. */
export const CATALOG_ONLY_FIELDS: ReadonlySet<string> = new Set(CATALOG_KIND_FIELDS);

/** Whether a source is an address a person can open: an http or https URL with a host. */
function readableUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() !== value || value === '') return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
}

/** A list of non-empty strings, without repeats, in the order it was written. */
function distinctStrings(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim() === '' || entry.trim() !== entry) return undefined;
    if (seen.has(entry)) return undefined;
    seen.add(entry);
  }
  return value as string[];
}

/** One identifier: no whitespace, written as it is read. */
const isIdentifier = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.trim() === value && !/\s/.test(value);

/** The keys a mapping writes, or none when the manifest writes no mapping there: what a reader tells apart from a value it refuses. */
function writtenKeys(value: unknown): ReadonlySet<string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return new Set<string>();
  return new Set(Object.keys(value as Record<string, unknown>));
}

/** The last segment of a dotted name: `code.service` reads as `service`. */
const lastSegment = (value: string): string => value.slice(value.lastIndexOf('.') + 1);

/**
 * Reads the `catalog:` schema of a manifest; absent when the manifest declares none, which keeps
 * every manifest written before the catalog reading as it did.
 */
export function readCatalogSchema(value: unknown, at: (path: (string | number)[]) => number, file: string): { schema?: CatalogSchema; findings: CatalogFinding[] } {
  const findings: CatalogFinding[] = [];
  /**
   * The part of `path` the manifest writes: the fields a reader reports on are often absent, and a path whose last key
   * is missing names no line of its own. The problem then stands at the deepest part that is there, so a missing
   * `source` names the prefix's line rather than the file's first one (ALX-3995 review).
   */
  const writtenPath = (path: (string | number)[]): (string | number)[] => {
    let node: unknown = value;
    let written = 0;
    while (written < path.length && node !== null && typeof node === 'object') {
      const segment = path[written]!;
      if (Array.isArray(node)) {
        if (typeof segment !== 'number' || segment >= node.length) break;
        node = node[segment];
      } else {
        if (!(String(segment) in (node as Record<string, unknown>))) break;
        node = (node as Record<string, unknown>)[String(segment)];
      }
      written += 1;
    }
    return path.slice(0, written);
  };
  const problem = (path: (string | number)[], message: string): void => {
    findings.push({ file, line: at(['catalog', ...writtenPath(path)]), message });
  };
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    problem([], '"catalog" declares the schema of the entity catalog: subgroup-kind-bound, attributes, origin-marks, extractor-mark, template-policies, concept-authorities, concept-prefixes and relations');
    return { findings };
  }
  const body = value as Record<string, unknown>;
  const known = new Set(['subgroup-kind-bound', 'attributes', 'origin-marks', 'extractor-mark', 'template-policies', 'concept-authorities', 'concept-prefixes', 'relations']);
  for (const key of Object.keys(body)) if (!known.has(key)) problem([key], `"${key}" is not a field of the catalog: the fields are ${[...known].join(', ')}`);
  const before = findings.length;
  const bound = body['subgroup-kind-bound'];
  if (typeof bound !== 'number' || !Number.isInteger(bound) || bound <= 0) problem(['subgroup-kind-bound'], `"subgroup-kind-bound" is the most kinds one subgroup holds, a whole number above zero, got ${JSON.stringify(bound)}`);
  const attributes = distinctStrings(body['attributes']);
  if (attributes === undefined) problem(['attributes'], '"attributes" is a list of the values the catalog marks as attributes of a kind rather than kinds, such as "version" or "coverage"');
  const originMarks = distinctStrings(body['origin-marks']);
  if (originMarks === undefined) problem(['origin-marks'], '"origin-marks" is a list of the ways a kind comes to be besides an extractor, such as "document" or "conversation"');
  const extractorMark = body['extractor-mark'];
  if (!isIdentifier(extractorMark)) problem(['extractor-mark'], `"extractor-mark" is the mark an extractor's id follows ("extractor code"), got ${JSON.stringify(extractorMark)}`);
  else if ((originMarks ?? []).includes(extractorMark)) problem(['extractor-mark'], `"extractor-mark" is ${JSON.stringify(extractorMark)}, and "origin-marks" declares it as a mark of its own: an extractor's mark is followed by its id`);
  const templatePolicies = distinctStrings(body['template-policies']);
  if (templatePolicies === undefined) problem(['template-policies'], '"template-policies" is a list of the template policies a kind declares, such as "page", "member" and "none"');
  const conceptAuthorities = readConceptAuthorities(body['concept-authorities'], at, problem);
  const writtenAuthorities = writtenKeys(body['concept-authorities']);
  const conceptPrefixes = readConceptPrefixes(body['concept-prefixes'], conceptAuthorities, writtenAuthorities, at, problem);
  const relations = new Map<string, string | undefined>();
  const relationLabels = new Map<string, Readonly<Record<string, { out: string; in: string }>>>();
  const rawRelations = body['relations'];
  if (rawRelations === null || typeof rawRelations !== 'object' || Array.isArray(rawRelations)) {
    problem(['relations'], '"relations" maps each relation name the catalog uses to the address of the standard that defines it, or to nothing for a plain verb');
  } else {
    for (const [name, source] of Object.entries(rawRelations as Record<string, unknown>)) {
      if (!isIdentifier(name)) { problem(['relations', name], `relation ${JSON.stringify(name)}: a relation name is a word, such as "c4.uses"`); continue; }
      let address = source;
      if (source !== null && typeof source === 'object' && !Array.isArray(source)) {
        const declaration = source as Record<string, unknown>;
        for (const key of Object.keys(declaration)) if (key !== 'source' && key !== 'labels') problem(['relations', name, key], `relation "${name}": unknown field "${key}"; expected source or labels`);
        address = declaration['source'];
        const labels: Record<string, { out: string; in: string }> = {};
        const raw = declaration['labels'];
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) problem(['relations', name, 'labels'], `relation "${name}": labels maps each language to out and in words`);
        else for (const [language, words] of Object.entries(raw as Record<string, unknown>)) {
          const held = words as { out?: unknown; in?: unknown } | null;
          if (held === null || typeof held !== 'object' || typeof held.out !== 'string' || held.out.trim() === '' || typeof held.in !== 'string' || held.in.trim() === '') {
            problem(['relations', name, 'labels', language], `relation "${name}": language "${language}" needs non-empty out and in words`);
          } else {
            for (const key of Object.keys(held)) if (key !== 'out' && key !== 'in') problem(['relations', name, 'labels', language, key], `relation "${name}": unknown direction "${key}"; expected out or in`);
            labels[language] = { out: held.out, in: held.in };
          }
        }
        relationLabels.set(name, labels);
      }
      if (address === null || address === undefined || address === '') { relations.set(name, undefined); continue; }
      if (!readableUrl(address)) { problem(['relations', name], `relation "${name}": the source is the address of the standard that defines it, such as "https://c4model.com/abstractions", or nothing for a plain verb, got ${JSON.stringify(address)}`); continue; }
      relations.set(name, address);
    }
  }
  if (findings.length > before) return { findings };
  return {
    schema: {
      subgroupKindBound: bound as number,
      attributes: attributes!,
      originMarks: originMarks!,
      extractorMark: extractorMark as string,
      templatePolicies: templatePolicies!,
      relations,
      relationLabels,
      conceptAuthorities,
      conceptPrefixes,
      line: at(['catalog']),
    },
    findings,
  };
}

/**
 * The authorities a concept id's prefix can have (`catalog.concept-authorities`): each one's meaning and whether a prefix
 * of it must name the standard that defines its concepts. A mapping absent means the catalog declares no registry; a
 * malformed one is a finding, and an entry left out is a prefix no kind may use.
 */
function readConceptAuthorities(
  value: unknown,
  at: (path: (string | number)[]) => number,
  problem: (path: (string | number)[], message: string) => void,
): ReadonlyMap<string, ConceptAuthority> {
  const authorities = new Map<string, ConceptAuthority>();
  if (value === undefined) return authorities;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    problem(['concept-authorities'], '"concept-authorities" maps each authority a concept id prefix can have to { description, source-required }: what the authority says of its concepts, and whether a prefix of it names the standard that defines them');
    return authorities;
  }
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isIdentifier(name) || name.includes('.')) { problem(['concept-authorities', name], `concept authority ${JSON.stringify(name)}: an authority is one word, such as "local" or "external"`); continue; }
    const declaration = raw as Record<string, unknown> | null;
    if (declaration === null || typeof declaration !== 'object' || Array.isArray(declaration)) {
      problem(['concept-authorities', name], `concept authority "${name}" is { description, source-required }: what it says of its concepts, and whether a prefix of it names the standard that defines them`);
      continue;
    }
    for (const key of Object.keys(declaration)) if (key !== 'description' && key !== 'source-required') problem(['concept-authorities', name, key], `concept authority "${name}": unknown field "${key}"; expected description or source-required`);
    const description = declaration['description'];
    const sourceRequired = declaration['source-required'];
    if (typeof description !== 'string' || description.trim() === '' || description.trim() !== description) { problem(['concept-authorities', name, 'description'], `concept authority "${name}": description is a sentence saying what a prefix of this authority means for its concepts`); continue; }
    if (typeof sourceRequired !== 'boolean') { problem(['concept-authorities', name, 'source-required'], `concept authority "${name}": source-required is true when a prefix of it names the standard that defines its concepts, false when the product defines them itself`); continue; }
    authorities.set(name, { name, description, sourceRequired, line: at(['catalog', 'concept-authorities', name]) });
  }
  return authorities;
}

/**
 * The prefixes the catalog's canonical concept ids begin with (`catalog.concept-prefixes`): what each means, who defines
 * the concepts under it, and what supports them without defining them. An entry whose authority is declared to name its
 * standard must name it, so the source of definition never hides among a kind's supporting references (ALX-3995).
 */
function readConceptPrefixes(
  value: unknown,
  authorities: ReadonlyMap<string, ConceptAuthority>,
  writtenAuthorities: ReadonlySet<string>,
  at: (path: (string | number)[]) => number,
  problem: (path: (string | number)[], message: string) => void,
): ReadonlyMap<string, ConceptPrefix> {
  const prefixes = new Map<string, ConceptPrefix>();
  if (value === undefined) return prefixes;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    problem(['concept-prefixes'], '"concept-prefixes" maps each prefix the catalog\'s canonical concept ids begin with to { meaning, authority, source?, references? }: what the prefix means and who defines its concepts');
    return prefixes;
  }
  if (Object.keys(value as Record<string, unknown>).length === 0) {
    // A registry declared and left empty would switch the check off while looking like a decision: a catalog that has
    // no such convention leaves the field out (ALX-3995 review).
    problem(['concept-prefixes'], '"concept-prefixes" is declared and holds no prefix, and a registry with nothing in it leaves every concept id\'s prefix unchecked: a catalog that declares no registry leaves the field out');
    return prefixes;
  }
  const declaredAuthorities = [...authorities.keys()].join(', ') || 'none';
  // A prefix naming an authority the manifest never writes is one defect, however many prefixes name it: one problem
  // names them all, in the order the registry writes them (the starter catalog has 63 under one authority). A prefix
  // naming an authority the manifest writes and the reader refuses carries no problem of its own: that authority's
  // finding already names the defect (ALX-3995 review).
  const unnamed = new Map<string, { readonly written: string; readonly prefixes: string[]; readonly line: number }>();
  for (const [prefix, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isIdentifier(prefix) || prefix.includes('.')) { problem(['concept-prefixes', prefix], `concept prefix ${JSON.stringify(prefix)}: a prefix is one word before the first dot of an id, such as "c4" in "c4.container"`); continue; }
    const line = at(['catalog', 'concept-prefixes', prefix]);
    const declaration = raw as Record<string, unknown> | null;
    if (declaration === null || typeof declaration !== 'object' || Array.isArray(declaration)) {
      problem(['concept-prefixes', prefix], `concept prefix "${prefix}" is { meaning, authority, source?, references? }: what the prefix means and who defines its concepts`);
      continue;
    }
    for (const key of Object.keys(declaration)) if (key !== 'meaning' && key !== 'authority' && key !== 'source' && key !== 'references') problem(['concept-prefixes', prefix, key], `concept prefix "${prefix}": unknown field "${key}"; expected meaning, authority, source or references`);
    const meaning = declaration['meaning'];
    if (typeof meaning !== 'string' || meaning.trim() === '' || meaning.trim() !== meaning) { problem(['concept-prefixes', prefix, 'meaning'], `concept prefix "${prefix}": meaning is a sentence saying what the concepts under this prefix are`); continue; }
    const authorityName = declaration['authority'];
    const authority = typeof authorityName === 'string' ? authorities.get(authorityName) : undefined;
    if (authority === undefined) {
      if (!(typeof authorityName === 'string' && writtenAuthorities.has(authorityName))) {
        const written = JSON.stringify(authorityName === undefined ? null : authorityName);
        const held = unnamed.get(written) ?? { written, prefixes: [], line };
        held.prefixes.push(prefix);
        unnamed.set(written, held);
      }
      continue;
    }
    const source = declaration['source'];
    if (source === undefined) {
      if (authority.sourceRequired) { problem(['concept-prefixes', prefix, 'source'], `concept prefix "${prefix}": its authority "${authority.name}" names the standard that defines its concepts, so the entry names that standard's address as source`); continue; }
    } else if (!readableUrl(source)) { problem(['concept-prefixes', prefix, 'source'], `concept prefix "${prefix}": source is the address of the standard that defines its concepts, such as "https://c4model.com/abstractions", got ${JSON.stringify(source)}`); continue; }
    const rawReferences = declaration['references'];
    let references: string[] = [];
    if (rawReferences !== undefined) {
      if (!Array.isArray(rawReferences) || rawReferences.length === 0 || rawReferences.some((entry) => !readableUrl(entry))) { problem(['concept-prefixes', prefix, 'references'], `concept prefix "${prefix}": references is a list of the addresses that support its concepts without defining them, or left out`); continue; }
      references = rawReferences as string[];
    }
    prefixes.set(prefix, { prefix, meaning, authority: authority.name, ...(source === undefined ? {} : { source: source as string }), references, line });
  }
  for (const held of unnamed.values()) {
    const named = held.prefixes.length === 1 ? `concept prefix "${held.prefixes[0]}"` : `concept prefixes ${held.prefixes.map((prefix) => `"${prefix}"`).join(', ')}`;
    problem(['concept-prefixes', held.prefixes[0]!], `${named}: authority names one of the catalog's concept authorities (${declaredAuthorities}), got ${held.written}`);
  }
  return prefixes;
}

/** The prefix of a canonical concept id: the word before its first dot, or the whole id when it holds none. */
export function conceptPrefixOf(id: string): string {
  const dot = id.indexOf('.');
  return dot === -1 ? id : id.slice(0, dot);
}

/** The ways a kind's row can be acquired, as the schema allows them: `extractor <id>`, or a declared mark. */
function acquisitionMark(value: string, schema: CatalogSchema): boolean {
  if (schema.originMarks.includes(value)) return true;
  const prefix = `${schema.extractorMark} `;
  return value.startsWith(prefix) && isIdentifier(value.slice(prefix.length));
}

/**
 * The words the catalogue shows of a kind: its name in every interface language and a sentence saying what it is. A
 * language the declaration leaves out is a finding, and the kind is kept with the words it has: the catalogue lists
 * every kind the product declares, and a reader of a language without a translation sees the kind's own key marked as
 * untranslated, never an English name in its place (madarch-8bdc.2.5).
 */
function readCatalogWords(
  decl: Record<string, unknown>,
  languages: readonly string[],
  problem: (path: (string | number)[], message: string) => void,
): { labels: Record<string, CatalogLabel>; descriptions: Record<string, string> } {
  const labels: Record<string, CatalogLabel> = {};
  const rawLabels = decl['labels'];
  if (rawLabels === null || typeof rawLabels !== 'object' || Array.isArray(rawLabels)) {
    problem(['labels'], `"labels" names the kind in each interface language (${languages.join(', ')}): the words one entity and several are called by`);
  } else {
    for (const [language, value] of Object.entries(rawLabels as Record<string, unknown>)) {
      if (!languages.includes(language)) { problem(['labels', language], `"${language}" is not a language of the wiki: the languages are ${languages.join(', ')}`); continue; }
      const word = value as Record<string, unknown> | null;
      if (value === null || typeof value !== 'object' || Array.isArray(value) || typeof word!['one'] !== 'string' || word!['one'].trim() === '' || typeof word!['many'] !== 'string' || word!['many'].trim() === '') {
        problem(['labels', language], 'a label is { one: <the name of one>, many: <the name of several> }');
        continue;
      }
      labels[language] = { one: word!['one'] as string, many: word!['many'] as string };
    }
    for (const language of languages) {
      if (labels[language] !== undefined || Object.hasOwn(rawLabels as Record<string, unknown>, language)) continue;
      problem(['labels'], `the kind has no name in "${language}": the catalogue names every kind in ${languages.join(' and ')}, and an untranslated name is never shown as an English one`);
    }
  }
  const descriptions: Record<string, string> = {};
  const rawDescription = decl['description'];
  if (rawDescription === null || typeof rawDescription !== 'object' || Array.isArray(rawDescription)) {
    problem(['description'], `"description" says what the kind is in each interface language (${languages.join(', ')}): a sentence saying what the kind is`);
  } else {
    for (const [language, text] of Object.entries(rawDescription as Record<string, unknown>)) {
      if (!languages.includes(language)) { problem(['description', language], `"${language}" is not a language of the wiki: the languages are ${languages.join(', ')}`); continue; }
      if (typeof text !== 'string' || text.trim() === '' || text.trim() !== text) { problem(['description', language], 'a description is a sentence'); continue; }
      descriptions[language] = text;
    }
    for (const language of languages) {
      if (descriptions[language] !== undefined || Object.hasOwn(rawDescription as Record<string, unknown>, language)) continue;
      problem(['description'], `the kind has no description in "${language}": the catalogue describes every kind in ${languages.join(' and ')}, and an untranslated description is never shown as an English one`);
    }
  }
  return { labels, descriptions };
}

/**
 * Reads one kind's catalog row. `problem` is the caller's finding, which names the file, the line and the kind;
 * a row with a problem returns nothing, so the kind is left out of the catalog and the rest still stand.
 */
export function readCatalogKind(
  name: string,
  decl: Record<string, unknown>,
  schema: CatalogSchema,
  groups: ReadonlyMap<string, CatalogGroup>,
  line: number,
  problem: (path: (string | number)[], message: string) => void,
  /**
   * Where a missing translation is reported. It is a finding of its own and never a reason to leave the kind out: a
   * product that has not translated a kind still shows it, marked as untranslated (madarch-8bdc.2.5).
   */
  wordsProblem: (path: (string | number)[], message: string) => void,
  /** The languages the wiki's interface speaks: a kind names and describes itself in each, or the catalogue says why. */
  languages: readonly string[],
  /** The groups the manifest reader already refused (a `parent` nobody declares): the kind adds no second finding. */
  refusedGroups: ReadonlySet<string> = new Set(),
): CatalogEntry | undefined {
  let sound = true;
  const fail = (path: (string | number)[], message: string): void => {
    sound = false;
    problem(path, message);
  };
  const derivesFrom = decl['derives-from'];
  if (derivesFrom !== undefined && (!Array.isArray(derivesFrom) || derivesFrom.some((entry) => typeof entry !== 'string' || entry.trim() === ''))) fail(['derives-from'], '"derives-from" is a list of the kinds whose discovery must finish first');
  const id = decl['id'];
  const words = readCatalogWords(decl, languages, wordsProblem);
  if (!isIdentifier(id)) fail(['id'], `"id" is the canonical concept id of the kind (one concept has one kind), such as "c4.container", got ${JSON.stringify(id)}`);
  const definition = decl['definition'];
  if (typeof definition !== 'string' || definition.trim() === '' || definition.trim() !== definition) fail(['definition'], `"definition" is one sentence saying what the kind is, got ${JSON.stringify(definition)}`);
  const sources = decl['sources'];
  if (!Array.isArray(sources) || sources.length === 0) fail(['sources'], '"sources" is a list of the addresses of the standards or documents the kind was taken from, so a person can read them');
  else for (const [index, source] of sources.entries()) if (!readableUrl(source)) fail(['sources', index], `"sources" holds ${JSON.stringify(source)}, which is not an http or https address: the standard or document is linked so a person can read it`);
  const acquisition = decl['acquisition'];
  const marks = distinctStrings(acquisition);
  if (marks === undefined) fail(['acquisition'], `"acquisition" is a list of the ways the kind comes to be: "${schema.extractorMark} <id>" or one of ${schema.originMarks.join(', ')}`);
  else for (const [index, mark] of marks.entries()) if (!acquisitionMark(mark, schema)) fail(['acquisition', index], `"acquisition" holds ${JSON.stringify(mark)}, which is not an acquisition of this catalog: "${schema.extractorMark} <id>" or one of ${schema.originMarks.join(', ')}`);
  const policy = decl['template-policy'];
  if (typeof policy !== 'string' || !schema.templatePolicies.includes(policy)) fail(['template-policy'], `"template-policy" is one of ${schema.templatePolicies.join(', ')}, got ${JSON.stringify(policy)}`);
  const subgroupName = decl['group'];
  let subgroup: CatalogGroup | undefined;
  if (typeof subgroupName !== 'string' || subgroupName.trim() === '') fail(['group'], '"group" names the subgroup of the catalog the kind belongs to');
  else {
    subgroup = groups.get(subgroupName);
    if (subgroup === undefined) fail(['group'], `"group" names the subgroup of the catalog the kind belongs to, and "groups" declares no ${JSON.stringify(subgroupName)}`);
    else if (refusedGroups.has(subgroupName)) { /* the group's own finding names the refused parent; the kind repeats nothing */ }
    else if (subgroup.parent === undefined) fail(['group'], `"group" names ${JSON.stringify(subgroupName)}, which no area holds: a catalog kind belongs to a subgroup, and a subgroup's "parent" names its area`);
    else if (!groups.has(subgroup.parent)) fail(['group'], `"group" names ${JSON.stringify(subgroupName)}, whose area ${JSON.stringify(subgroup.parent)} "groups" does not declare`);
  }
  const rawConstraints = decl['relation-constraints'];
  const out: string[] = [];
  const into: string[] = [];
  if (rawConstraints === null || typeof rawConstraints !== 'object' || Array.isArray(rawConstraints)) {
    fail(['relation-constraints'], '"relation-constraints" is { out: [<relation>, ...], in: [<relation>, ...] }: the relations the kind may carry, out and in');
  } else {
    const body = rawConstraints as Record<string, unknown>;
    for (const key of Object.keys(body)) if (key !== 'out' && key !== 'in') fail(['relation-constraints', key], `"${key}" is not a field of "relation-constraints": the fields are out and in`);
    for (const [field, into2] of [['out', out], ['in', into]] as const) {
      const list = body[field];
      if (list === undefined) { fail(['relation-constraints', field], `"relation-constraints" names "${field}", the relations the kind may carry in that direction, as a list (empty when it carries none)`); continue; }
      if (!Array.isArray(list)) { fail(['relation-constraints', field], `"${field}" is a list of the catalog's relations, empty when the kind carries none`); continue; }
      for (const [index, relation] of list.entries()) {
        if (typeof relation !== 'string' || !schema.relations.has(relation)) { fail(['relation-constraints', field, index], `the relation ${JSON.stringify(relation)} is not one of the catalog's relations (${[...schema.relations.keys()].join(', ')}): "catalog.relations" declares every relation name the catalog uses`); continue; }
        into2.push(relation);
      }
    }
  }
  if (!sound || subgroup === undefined || typeof id !== 'string') return undefined;
  return {
    name,
    id,
    area: subgroup.parent as string,
    subgroup: subgroup.name,
    definition: definition as string,
    sources: sources as string[],
    acquisition: marks!,
    relationsOut: out,
    relationsIn: into,
    templatePolicy: policy as string,
    ...(Array.isArray(derivesFrom) ? { derivesFrom: derivesFrom as string[] } : {}),
    labels: words.labels,
    descriptions: words.descriptions,
    line,
  };
}

/**
 * The findings of the catalog as a whole: a subgroup above its bound, a subgroup or an area no kind stands in,
 * two kinds of one concept id, and a value the catalog marks as an attribute declared as a kind.
 */
export function catalogFindings(
  schema: CatalogSchema,
  groups: ReadonlyMap<string, CatalogGroup>,
  entries: ReadonlyMap<string, CatalogEntry>,
  file: string,
): CatalogFinding[] {
  const findings: CatalogFinding[] = [];
  const order = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
  const subgroups = [...groups.values()].filter((group) => group.parent !== undefined).sort((left, right) => order(left.name, right.name));
  const bySubgroup = new Map<string, string[]>();
  for (const entry of entries.values()) {
    const held = bySubgroup.get(entry.subgroup) ?? [];
    held.push(entry.name);
    bySubgroup.set(entry.subgroup, held);
  }
  // A group the catalog does not fill is the product's own business — a product may declare a group for the kinds it
  // will hold later — so the check refuses only a subgroup above its bound, and no invented gap.
  for (const subgroup of subgroups) {
    const held = (bySubgroup.get(subgroup.name) ?? []).sort(order);
    if (held.length > schema.subgroupKindBound) findings.push({ file, line: subgroup.line, message: `subgroup "${subgroup.name}": ${held.length} kinds (${held.join(', ')}), above the bound of ${schema.subgroupKindBound} a subgroup holds ("catalog: subgroup-kind-bound")` });
  }
  const concepts = new Map<string, string>();
  for (const entry of entries.values()) {
    const first = concepts.get(entry.id);
    if (first !== undefined) { findings.push({ file, line: entry.line, message: `kind "${entry.name}": the concept id "${entry.id}" is the id of kind "${first}", and one concept has one kind: the kind a second area shares stands in one subgroup, and the other refers to it` }); continue; }
    concepts.set(entry.id, entry.name);
  }
  const attributes = new Set(schema.attributes);
  for (const entry of entries.values()) {
    const attribute = [entry.id, lastSegment(entry.id), lastSegment(entry.name)].find((value) => attributes.has(value));
    if (attribute !== undefined) findings.push({ file, line: entry.line, message: `kind "${entry.name}": "${attribute}" is a value the catalog marks as an attribute ("catalog.attributes"), not a kind` });
  }
  // A catalog that declares its prefixes refuses an id whose prefix it does not declare: the registry says what the
  // prefix means and who defines its concepts, so a new prefix is a declared decision, never a typo (ALX-3995).
  if (schema.conceptPrefixes.size > 0) {
    for (const entry of [...entries.values()].sort((left, right) => order(left.name, right.name))) {
      const prefix = conceptPrefixOf(entry.id);
      if (schema.conceptPrefixes.has(prefix)) continue;
      findings.push({ file, line: entry.line, message: `kind "${entry.name}": the concept id "${entry.id}" begins with "${prefix}", and "catalog.concept-prefixes" declares no such prefix: every canonical concept id begins with a prefix whose meaning and authority the catalog states` });
    }
  }
  return findings;
}
