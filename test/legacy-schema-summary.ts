/**
 * The compact answer of `graph_schema` (ALX-2178, section 1): graph readers receive one small index of the product's
 * catalogue — its entry points, its kinds and its edge kinds — and the fields of the kinds and edges an agent names,
 * paged by a cursor. The full SDL stays on HTTP (`POST /graphql` and the reader's own schema route); an agent that was
 * handed it read 181,034 tokens of SDL before it could discover how to read a file, and the transport cut the answer
 * before the discovery it needed.
 *
 * The summary is read from the schema the SDL builds, never from a second derivation: `Query`'s fields are the entry
 * points, a kind's type is its entity type, and every field's type is the schema's own `GraphQLType`, so an agent reads
 * `String!` or `KindCodeFileConnection!` rather than the parse tree the SDL was read from. A detail page answers whole
 * items until the window is spent and names the cursor that continues it: nothing is silently cut.
 */
import { buildSchema, isInterfaceType, isObjectType, parse, validate, type GraphQLSchema } from 'graphql';
import { byCodePoint } from '../src/model/order.js';
import { MANIFEST_KIND, entityTypeNameOf, typeNameOf } from '../src/graphql/names.js';
import type { GraphContract } from '../src/graph/contract.js';

const WHERE = 'test/legacy-schema-summary.ts';

/**
 * How much of the summary one answer may hold. The answer travels in one command response: the agent's HTTP server refuses a
 * body past 256 KiB (`src/fill/agent-graph.ts`) and the plugin protocol bounds a message at 1 MiB
 * (`src/plugin/host-limits.ts`), so the window is a conservative eighth of the smaller bound, leaving the JSON-RPC
 * envelope and the client's own context ample room. A page that would pass it names the cursor that continues.
 */
const SCHEMA_WINDOW_BYTES = 32 * 1024;

/** The largest page a caller may ask for: a request bounds the number of items, never the bytes a page holds. */
const SCHEMA_PAGE_LIMIT = 500;

/** One item of the index or of a detail page, as the agent reads it. */
type SummaryItem = Readonly<Record<string, unknown>>;

/** A cursor: the request it belongs to and the item it continues at, encoded so a client can only hand it back. */
interface CursorState {
  readonly part: 'index' | 'details';
  readonly kinds: readonly string[];
  readonly edges: readonly string[];
  readonly at: number;
}

/** The SDL built once per revision: the fields and roots of one schema do not change while it is served. */
const parsed = new Map<string, { readonly schema: GraphQLSchema; readonly query: readonly SummaryItem[]; readonly types: ReadonlyMap<string, readonly SummaryItem[]> }>();

/** One field or argument as it is printed in the SDL: `GraphQLType.toString()` is the type the agent has to write. */
interface NamedType {
  readonly name: string;
  readonly type: { toString(): string };
}

/** The fields of one schema's types and the entry points of its `Query`, built once and kept by the SDL's own text. */
function schemaOf(sdl: string): { readonly schema: GraphQLSchema; readonly query: readonly SummaryItem[]; readonly types: ReadonlyMap<string, readonly SummaryItem[]> } {
  const held = parsed.get(sdl);
  if (held !== undefined) return held;
  const schema = buildSchema(sdl);
  const fieldOf = (field: NamedType & { readonly args: readonly NamedType[] }): SummaryItem => ({
    name: field.name,
    type: field.type.toString(),
    ...(field.args.length === 0 ? {} : { args: field.args.map((argument) => ({ name: argument.name, type: argument.type.toString() })) }),
  });
  const fieldsOf = (type: { getFields(): Readonly<Record<string, NamedType & { readonly args: readonly NamedType[] }>> }): SummaryItem[] => Object.values(type.getFields()).map((field) => fieldOf(field));
  const types = new Map<string, SummaryItem[]>();
  for (const named of Object.values(schema.getTypeMap())) {
    if ((isObjectType(named) || isInterfaceType(named)) && named.name !== 'Query' && !named.name.startsWith('__')) types.set(named.name, fieldsOf(named));
  }
  const queryType = schema.getQueryType();
  const read = { schema, query: queryType === null || queryType === undefined ? [] : fieldsOf(queryType), types };
  parsed.set(sdl, read);
  while (parsed.size > 8) parsed.delete(parsed.keys().next().value!);
  return read;
}

/** The list root of a kind, as the schema builds it: the catalogue's own kind answers as `allCatalogueEntity`. */
function listRootOf(kind: string): string {
  return kind === MANIFEST_KIND ? 'allCatalogueEntity' : `all${typeNameOf(kind)}`;
}

/** A refusal the tool answers as its own content, with the place it was made at. */
function refusal(message: string): { answer: unknown; isError: true } {
  return { answer: { error: { code: 'refused', message } }, isError: true };
}

/** Whether a value is a list of distinct non-empty names, as `kinds` and `edges` are. */
function names(value: unknown, field: string): readonly string[] | string {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return `${WHERE}: "${field}" is a list of names`;
  const held: string[] = [];
  for (const [index, name] of value.entries()) {
    if (typeof name !== 'string' || name.trim() === '') return `${WHERE}: "${field}[${String(index)}]" is a non-empty name`;
    held.push(name);
  }
  return [...new Set(held)].sort(byCodePoint);
}

/** The state a cursor carries, or the sentence saying why it is no cursor of this request. */
function cursorOf(cursor: string, kinds: readonly string[], edges: readonly string[]): CursorState | string {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return `${WHERE}: "cursor" is the value an earlier answer named, never a text of the caller's own`;
  }
  if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) return `${WHERE}: "cursor" is the value an earlier answer named`;
  const held = decoded as Partial<CursorState>;
  const part = held.part;
  if (part !== 'index' && part !== 'details') return `${WHERE}: "cursor" names no part of the summary`;
  if (!Array.isArray(held.kinds) || !held.kinds.every((name) => typeof name === 'string')) return `${WHERE}: "cursor" holds no kind list`;
  if (!Array.isArray(held.edges) || !held.edges.every((name) => typeof name === 'string')) return `${WHERE}: "cursor" holds no edge list`;
  const at = held.at;
  if (typeof at !== 'number' || !Number.isInteger(at) || at < 0) return `${WHERE}: "cursor" names no place to continue at`;
  if (part !== (kinds.length === 0 && edges.length === 0 ? 'index' : 'details')) return `${WHERE}: "cursor" continues another request: it names the ${part} of the summary, and this call asks for ${kinds.length === 0 && edges.length === 0 ? 'the index' : 'details'}`;
  if (held.kinds.join('\u0000') !== kinds.join('\u0000') || held.edges.join('\u0000') !== edges.join('\u0000')) return `${WHERE}: "cursor" continues another request: it names the kinds ${JSON.stringify(held.kinds)} and the edges ${JSON.stringify(held.edges)}, and this call names ${JSON.stringify(kinds)} and ${JSON.stringify(edges)}`;
  return { part, kinds, edges, at };
}

/** The cursor that continues one request at one item. */
function cursorAt(state: CursorState, at: number): string {
  return Buffer.from(JSON.stringify({ ...state, at }), 'utf8').toString('base64url');
}

/** The instruction an agent reads beside the index: what the parts are and how to ask for more. */
const INSTRUCTIONS: readonly string[] = [
  'The schema is the product catalogue the graph holds. Each kind names its GraphQL entity type and the root that lists it ("list", for example allCodeFile); that root takes first, after, where, orderBy and lang, and "<list>Aggregate" counts the same rows.',
  'Call graph_schema with {"kinds": [...], "edges": [...]} for the fields, keys and edge ends of the kinds and edges you chose. A large answer names a "next" cursor: call again with the same kinds and edges and that cursor.',
  'Read through graph_query: { <list>(first: 20) { totalCount edges { node { id kind ...fields } } } }, naming <list> by the kind\'s list root in this answer; or entityByKey(kind: ..., key: {...}); or one entity\'s edges both ways.',
  'A file\'s text is read through graph_text (one field, a line range) or Query.source (repository and path, answered by the pinned blob). The full SDL is served over HTTP only.',
];

/** The scalar types a field may name, as the SDL writes them, with and without the non-null marker. */
const SCALAR_FIELD_TYPES = new Set(['String', 'String!', 'Int', 'Int!', 'BigInt', 'BigInt!', 'Boolean', 'Boolean!', 'DateTime', 'DateTime!', 'JSON', 'JSON!', 'ID', 'ID!']);

/** A query against the first kind's own type, valid against the schema, that an agent can copy and change. */
function exampleOf(schema: GraphQLSchema, kinds: readonly { readonly name: string; readonly type: string }[]): SummaryItem | undefined {
  const candidates: string[] = [];
  if (kinds.length > 0) {
    const first = kinds[0]!;
    const held = schema.getType(first.type);
    if (held !== undefined && 'getFields' in held) {
      // `id` and `kind` are on every entity and lead the example already: a field named again would repeat them.
      const chosen = Object.values(held.getFields())
        .filter((field) => field.name !== 'id' && field.name !== 'kind' && SCALAR_FIELD_TYPES.has(String(field.type)))
        .slice(0, 4)
        .map((field) => field.name);
      candidates.push(`{ ${listRootOf(first.name)}(first: 2) { totalCount edges { node { ${['id', 'kind', ...chosen].join(' ')} } } } }`);
    }
  }
  candidates.push('{ home { id kind label } }');
  for (const query of candidates) {
    try {
      if (validate(schema, parse(query)).length === 0) return { query, variables: {} };
    } catch {
      // A candidate that does not parse is no example: the next one is tried, and none is a valid answer too.
    }
  }
  return undefined;
}

/**
 * The compact answer of `graph_schema`: the index of entry points, kinds and edges, or the details of the kinds and
 * edges the caller named, paged by a cursor within the window. A name the catalogue does not hold is refused with the
 * names it does hold, so a mistyped kind costs one small answer rather than a guessed query.
 */
export function schemaSummary(sdl: string, contract: GraphContract, input: unknown): { answer: unknown; isError: boolean } {
  try {
    if (input !== null && (typeof input !== 'object' || Array.isArray(input))) return refusal(`${WHERE}: the arguments are one object`);
    const args = (input ?? {}) as Record<string, unknown>;
    const kinds = names(args['kinds'], 'kinds');
    if (typeof kinds === 'string') return refusal(kinds);
    const edges = names(args['edges'], 'edges');
    if (typeof edges === 'string') return refusal(edges);
    const limit = args['limit'];
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > SCHEMA_PAGE_LIMIT)) return refusal(`${WHERE}: "limit" is a whole number of items, 1 to ${String(SCHEMA_PAGE_LIMIT)}`);
    const read = schemaOf(sdl);
    const catalogue = [...contract.vertex].map((vertex) => ({ name: vertex.name, type: entityTypeNameOf(vertex.name), key: [...vertex.key] })).sort((left, right) => byCodePoint(left.name, right.name));
    const catalogueEdges = [...contract.edge].map((edge) => ({ name: edge.name, from: [...edge.from], to: [...edge.to], cardinality: edge.cardinality, repeats: edge.repeats, ...(edge.discriminator === undefined ? {} : { discriminator: edge.discriminator }) })).sort((left, right) => byCodePoint(left.name, right.name));
    const kindNames = new Set(catalogue.map((kind) => kind.name));
    const edgeNames = new Set(catalogueEdges.map((edge) => edge.name));
    const unknownKinds = kinds.filter((name) => !kindNames.has(name));
    if (unknownKinds.length > 0) return refusal(`${WHERE}: the catalogue holds no kind ${unknownKinds.map((name) => JSON.stringify(name)).join(', ')}: it holds ${catalogue.map((kind) => kind.name).join(', ')}`);
    const unknownEdges = edges.filter((name) => !edgeNames.has(name));
    if (unknownEdges.length > 0) return refusal(`${WHERE}: the catalogue holds no edge ${unknownEdges.map((name) => JSON.stringify(name)).join(', ')}: it holds ${catalogueEdges.map((edge) => edge.name).join(', ')}`);
    const cursorArg = args['cursor'];
    if (cursorArg !== undefined && typeof cursorArg !== 'string') return refusal(`${WHERE}: "cursor" is the value an earlier answer named`);
    const part = kinds.length === 0 && edges.length === 0 ? 'index' : 'details';
    let at = 0;
    if (cursorArg !== undefined) {
      const held = cursorOf(cursorArg, kinds, edges);
      if (typeof held === 'string') return refusal(held);
      at = held.at;
    }
    const items = part === 'index' ? indexItems(read.query, catalogue, catalogueEdges) : detailItems(read.types, catalogue, catalogueEdges, kinds, edges);
    if (at > items.length) return refusal(`${WHERE}: the cursor continues past the ${String(items.length)} items this request holds`);
    const page: SummaryItem[] = [];
    let bytes = 0;
    let index = at;
    let oversized = false;
    while (index < items.length && (limit === undefined || page.length < limit)) {
      const item = items[index]!;
      const size = Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
      if (page.length > 0 && bytes + size > SCHEMA_WINDOW_BYTES) break;
      if (page.length === 0 && size > SCHEMA_WINDOW_BYTES) oversized = true;
      page.push(item);
      bytes += size;
      index += 1;
    }
    const next = index < items.length ? cursorAt({ part, kinds, edges, at }, index) : undefined;
    return {
      answer: {
        schema: {
          part,
          ...(part === 'index' ? { example: exampleOf(read.schema, catalogue) } : {}),
          items: page,
          ...(next === undefined ? {} : { next }),
          windowBytes: SCHEMA_WINDOW_BYTES,
          ...(oversized ? { note: 'one item is larger than the window and was answered whole, so this page holds it alone' } : {}),
          ...(at === 0 ? { instructions: INSTRUCTIONS } : {}),
        },
      },
      isError: false,
    };
  } catch (error) {
    return { answer: { error: { code: 'refused', message: `${WHERE}: ${error instanceof Error ? error.message : String(error)}` } }, isError: true };
  }
}

/**
 * The index: every kind first, then every edge, then the entry points the engine itself declares. A kind's own list and
 * aggregate roots are not listed one by one — the kind's item names its list root — so the first page an agent reads is
 * the catalogue's kinds rather than a page of generated root names.
 */
function indexItems(query: readonly SummaryItem[], catalogue: readonly { readonly name: string; readonly type: string; readonly key: readonly string[] }[], edges: readonly SummaryItem[]): readonly SummaryItem[] {
  const generated = new Set(catalogue.flatMap((kind) => [listRootOf(kind.name), `${listRootOf(kind.name)}Aggregate`]));
  return [
    ...catalogue.map((kind) => ({ t: 'kind', name: kind.name, type: kind.type, list: listRootOf(kind.name), key: kind.key })),
    ...edges.map((edge) => ({ t: 'edge', ...edge })),
    ...query.filter((root) => !generated.has(String(root['name']))).map((root) => ({ t: 'root', ...root })),
  ];
}

/** The details: each chosen kind's fields and key edges, and each chosen edge's fields, one item at a time. */
function detailItems(types: ReadonlyMap<string, readonly SummaryItem[]>, catalogue: readonly { readonly name: string; readonly type: string; readonly key: readonly string[] }[], edges: readonly SummaryItem[], kinds: readonly string[], edgeNames: readonly string[]): readonly SummaryItem[] {
  const items: SummaryItem[] = [];
  for (const name of kinds) {
    const kind = catalogue.find((held) => held.name === name)!;
    items.push({ t: 'kind', name: kind.name, type: kind.type, list: listRootOf(kind.name), key: kind.key });
    for (const field of types.get(kind.type) ?? []) items.push({ t: 'field', kind: kind.name, ...field });
  }
  for (const name of edgeNames) {
    const edge = edges.find((held) => held.name === name)!;
    items.push({ t: 'edge', ...edge });
    for (const field of types.get(`${typeNameOf(name)}Edge`) ?? []) items.push({ t: 'edgeField', edge: name, ...field });
  }
  return items;
}
