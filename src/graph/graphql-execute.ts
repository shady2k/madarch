import { resolve } from 'node:path';
import { log } from '../obs/log.js';
import { withSpan, withSpanSync } from '../obs/trace.js';
/**
 * The GraphQL API's executor (decision 0036, sections 1, 4 and 5): one operation, one read-only snapshot transaction,
 * the schema derived from the product's published manifest, and the read layer's resolvers. Admission refuses a query
 * deeper than MAX_DEPTH before any read; each request has its own configurable deadline (30 seconds by default).
 * A refused or stopped query returns no data and one error whose `extensions.code` names the limit.
 */
import { GraphRefusal, type GraphRefusalBody } from './validation.js';
import { buildSchema, execute, getNamedType, getNullableType, getVariableValues, isInterfaceType, isListType, isObjectType, Kind, parse, validate, valueFromASTUntyped, visit, type GraphQLInterfaceType, type GraphQLScalarType, type GraphQLSchema, type DocumentNode, type FieldNode, type GraphQLNamedType, type GraphQLOutputType, type OperationDefinitionNode, type SelectionSetNode } from 'graphql';
import type { DatabaseOwner, OuterTransaction } from '../adapters/database-owner.js';
import { composePage, type ComposedSection } from '../page-contract/compose.js';
import { erdProjectionProblem } from './erd-projection-contract.js';
import { collectProjection, sectionPageVariables } from '../page-contract/section-cursor.js';
import { sha256Hex } from './digest.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { readPublishedManifestWithRevision } from './manifest-publication.js';
import { publishedManifestOf } from '../graphql/manifest.js';
import { OWNED_LINK_COUNT_FIELD, RELATION_COUNT_FIELD, SchemaRefusal } from '../graphql/names.js';
import { COCHANGE_ROWS, MAX_TRAIL_ROWS, RANKED_ROWS, SEARCH_GROUP_ROWS } from '../graphql/read-limits.js';
import { ReadContext, entityOf } from './graphql-read.js';
import { graphqlSchemaOf, SCHEMA_GENERATOR_VERSION } from '../graphql/schema.js';
import { readPublishedTemplates, templateAssertionsRevision, templateBootstrap, templatesOf } from './product-templates.js';

/**
 * The depth a query may reach, counting the root field as one (decision 0036, section 5; seven since the portal frame's
 * return, so a page can reach a commit's author through the relation that names it).
 */
export const MAX_DEPTH = 7;
/** The deadline of one operation, in milliseconds. */
export const DEADLINE_MS = 30_000;
/** The aliases one operation may hold (decision 0036, section 5). */
export const MAX_ALIASES = 50;
/** The nodes one operation may cost, the product of the `first`s along every connection on a path summed (section 5). */
export const MAX_NODES = 5000;
// A projection count can traverse the selected scope even when its row window is empty.
const RELATION_COUNT_COST = 200;
/** The largest response, in bytes (section 5). */
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** A refusal the API answers with no data and one coded error. */
export class GraphqlRefusal extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
  }
}

/** One operation a client sends. */
export interface GraphqlOperation {
  readonly query: string;
  readonly variables?: Readonly<Record<string, unknown>>;
  readonly operationName?: string | null;
  readonly lang?: string;
}

/** What the executor needs of the product it answers for. */
export interface GraphqlProduct {
  readonly deadlineMs?: number;
  /**
   * The read of one file's text by the blob the graph names (decision 0037): the role that answers a read gives it, and a
   * product without one answers the field with null.
   */
  readonly readText?: (ask: { readonly repository: string; readonly path: string; readonly blob: string; readonly moved: boolean; readonly from: number; readonly to?: number; readonly fromColumn?: number }) => Promise<Record<string, unknown> | undefined>;
  /** The published manifest, when the caller already holds it; left out, it is read inside the operation's snapshot. */
  readonly manifest?: KindsManifest;
  /** The worker's bounded cache of immutable, fingerprinted declarations. */
  readonly manifests?: Map<string, KindsManifest>;
  readonly sourceProduct?: { readonly own: string; readonly linked: readonly string[] };
  readonly readPinnedText?: (repository: string, path: string, exclude: readonly string[], range: import('../knowledge/product-pinned-source.js').SourceRange) => Promise<Record<string, unknown> | undefined>;
  readonly folder: string;
  /** One page of every log the product keeps, read from the machine's own files rather than the graph. */
  readonly logs?: (asked: Readonly<Record<string, unknown>>) => unknown;
}

/** The answer of one operation: the GraphQL result, and the HTTP status a route gives it. */
export interface GraphqlAnswer {
  readonly status: number;
  readonly body: MessageBody;
}

/** The GraphQL response shape: `data` only on success, one error on a refusal. */
export interface MessageBody {
  readonly data?: unknown;
  readonly errors?: readonly { message: string; extensions?: { code: string; path?: string } | GraphRefusalBody }[];
}

function inputRefusal(error: GraphRefusal): GraphqlAnswer {
  return { status: 400, body: { errors: [{ message: `${error.path || '/'}: expected ${error.expected}`, extensions: error.toJSON() }] } };
}

/** A non-null resolver error can produce a response before its sibling batches finish reading the snapshot. */
async function executeRead(args: Parameters<typeof execute>[0]): Promise<Awaited<ReturnType<typeof execute>>> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const result = await execute({ ...args, hooks: { asyncWorkFinished: () => resolve() } });
  // Request validation can return before GraphQL starts execution and installs the hook.
  if (result.data !== undefined) await promise;
  return result;
}

/** The schemas derived so far, by their SDL: one build per manifest revision. */
const schemas = new Map<string, GraphQLSchema>();

/** What one published catalogue derives once (ALX-2181): its schema and the SDL it was built from. */
interface PublishedModel {
  readonly published: ReturnType<typeof publishedManifestOf>;
  readonly sdl: string;
  readonly schema: GraphQLSchema;
}

/**
 * The models keyed by the catalogue's own revision and the generator's (ALX-2181): the 181k-token SDL of a product's
 * catalogue is derived once for one publication, never on a fact write and never before this cache is asked. The
 * revision is the store's publication fingerprint, read in the page's own snapshot, so a hit is the same catalogue byte
 * for byte; a key is dropped only when a newer publication takes its place.
 */
const models = new Map<string, PublishedModel>();
const MODELS_HELD = 4;

/** The templates of one published catalogue, read and parsed once per revision (ALX-2181). */
const templateCache = new Map<string, Awaited<ReturnType<typeof readPublishedTemplates>>>();

function modelOf(manifest: KindsManifest, revision: string | undefined): PublishedModel {
  // A caller that brought its own manifest names no publication: its schema is derived, never cached under a key that
  // would answer a different catalogue.
  if (revision === undefined) {
    return withSpanSync('graphql.schema.derive', { 'graphql.schema.generator': String(SCHEMA_GENERATOR_VERSION) }, () => {
      const published = publishedManifestOf(manifest);
      const sdl = graphqlSchemaOf(published);
      return { published, sdl, schema: schemaOf(sdl) };
    });
  }
  const key = `${revision}\u0000${SCHEMA_GENERATOR_VERSION}`;
  const held = models.get(key);
  if (held !== undefined) return held;
  const derived = withSpanSync('graphql.schema.derive', { 'graphql.schema.generator': String(SCHEMA_GENERATOR_VERSION) }, () => {
    const published = publishedManifestOf(manifest);
    const sdl = graphqlSchemaOf(published);
    return { published, sdl, schema: schemaOf(sdl) };
  });
  // A key that stands is the one this page reads now: an older publication is dropped before the new one is held.
  models.delete(key);
  models.set(key, derived);
  while (models.size > MODELS_HELD) models.delete(models.keys().next().value!);
  return derived;
}

/** The schema of one SDL, with the scalars' own serialisation and the interface's concrete types. */
function schemaOf(sdl: string): GraphQLSchema {
  const held = schemas.get(sdl);
  if (held !== undefined) return held;
  const schema = buildSchema(sdl);
  for (const [name, serialize] of [
    ['BigInt', (value: unknown) => (value === null || value === undefined ? null : String(value))],
    ['DateTime', (value: unknown) => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString() : String(value))],
    ['JSON', (value: unknown) => value],
  ] as const) {
    const scalar = schema.getType(name) as GraphQLScalarType | undefined;
    if (scalar === undefined) continue;
    (scalar as unknown as { serialize: (value: unknown) => unknown }).serialize = serialize;
    (scalar as unknown as { parseValue: (value: unknown) => unknown }).parseValue = (value) => value;
  }
  const entity = schema.getType('Entity') as GraphQLInterfaceType | undefined;
  if (entity !== undefined) entity.resolveType = (value) => entityOf(value)?.typeName;
  schemas.set(sdl, schema);
  while (schemas.size > 8) schemas.delete(schemas.keys().next().value!);
  return schema;
}

/** The operation one request names, or the only one the document holds. */
function selectedOperation(document: DocumentNode, operationName: string | null | undefined): OperationDefinitionNode | undefined {
  const operations = document.definitions.filter((definition): definition is OperationDefinitionNode => definition.kind === Kind.OPERATION_DEFINITION);
  if (operationName === null || operationName === undefined) return operations.length === 1 ? operations[0] : undefined;
  return operations.find((operation) => operation.name?.value === operationName);
}

/** The largest field-chain depth of the selected operation, fragments inlined (decision 0036, section 5). */
export function queryDepth(document: DocumentNode, operationName?: string | null): number {
  const fragments = new Map<string, SelectionSetNode>();
  for (const definition of document.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition.selectionSet);
  const depthOf = (set: SelectionSetNode, seen: ReadonlySet<string>): number => {
    let max = 0;
    for (const selection of set.selections) {
      if (selection.kind === Kind.FIELD) {
        max = Math.max(max, 1 + (selection.selectionSet === undefined ? 0 : depthOf(selection.selectionSet, seen)));
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        max = Math.max(max, depthOf(selection.selectionSet, seen));
      } else {
        const name = selection.name.value;
        const held = fragments.get(name);
        if (held === undefined || seen.has(name)) continue;
        max = Math.max(max, depthOf(held, new Set([...seen, name])));
      }
    }
    return max;
  };
  const operation = selectedOperation(document, operationName);
  const max = operation === undefined ? 0 : depthOf(operation.selectionSet, new Set<string>());
  // Depth counts the selections below the root's own set: one root field alone is depth 0, and a list's edges, its
  // nodes and their fields are three. Section 5's six then leaves a list of entities with a relation on each.
  return Math.max(0, max - 1);
}

/** The aliases the selected operation writes, fragments inlined once each. */
export function queryAliases(document: DocumentNode, operationName?: string | null): number {
  const fragments = new Map<string, SelectionSetNode>();
  for (const definition of document.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition.selectionSet);
  const countOf = (set: SelectionSetNode, seen: ReadonlySet<string>): number => {
    let total = 0;
    for (const selection of set.selections) {
      if (selection.kind === Kind.FIELD) {
        if (selection.alias !== undefined) total += 1;
        if (selection.selectionSet !== undefined) total += countOf(selection.selectionSet, seen);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        total += countOf(selection.selectionSet, seen);
      } else {
        const name = selection.name.value;
        const held = fragments.get(name);
        if (held === undefined || seen.has(name)) continue;
        total += countOf(held, new Set([...seen, name]));
      }
    }
    return total;
  };
  const operation = selectedOperation(document, operationName);
  return operation === undefined ? 0 : countOf(operation.selectionSet, new Set<string>());
}

function argumentOf(field: FieldNode, name: string, variables: Readonly<Record<string, unknown>> | undefined): unknown {
  const argument = field.arguments?.find(one => one.name.value === name);
  return argument === undefined ? undefined : valueFromASTUntyped(argument.value, variables);
}

function boundedRows(value: unknown, limits: { readonly default: number; readonly max: number }): number {
  return typeof value === 'number' && Number.isInteger(value) ? Math.min(Math.max(0, value), limits.max) : limits.default;
}

/** Ordinary lists that can reach an Entity without passing through a connection. */
function entityListRows(schema: GraphQLSchema, parent: GraphQLNamedType | undefined, type: GraphQLOutputType | undefined, field: FieldNode, variables: Readonly<Record<string, unknown>> | undefined): number {
  if (type === undefined || !isListType(getNullableType(type))) return 1;
  // Connection edges already carry the connection's first in the ordinary multiplier.
  if (field.name.value === 'edges' && parent?.name.endsWith('Connection')) return 1;
  switch (getNamedType(type).name) {
    case 'Cochange': return boundedRows(argumentOf(field, 'first', variables), COCHANGE_ROWS);
    case 'Ranked': return boundedRows(argumentOf(field, 'n', variables), RANKED_ROWS);
    case 'Entity': return MAX_TRAIL_ROWS;
    case 'SearchHit': return 1; // The searchGroups field budgets each group's results.
    case 'SearchGroup': {
      // Grouped search reaches entities only through results. Bound both the groups and each group's results.
      const kinds = argumentOf(field, 'kinds', variables);
      const entity = schema.getType('Entity');
      // The catalogue can also contribute its own group beside the grouped hits.
      const allGroups = (isInterfaceType(entity) ? schema.getPossibleTypes(entity).length : 0) + 1;
      const selected = Array.isArray(kinds) ? kinds : typeof kinds === 'string' ? [kinds] : undefined;
      const groups = selected === undefined ? allGroups : Math.min(selected.length + Number(selected.includes('catalogue')), allGroups);
      return groups * boundedRows(argumentOf(field, 'perKind', variables), SEARCH_GROUP_ROWS);
    }
    // An unbounded list, such as assertion history, cannot safely host an ownership count.
    default: return MAX_NODES;
  }
}

/** The field's output type, including whether it returns an ordinary list. */
function fieldTypeOf(parent: GraphQLNamedType | undefined, field: FieldNode): GraphQLOutputType | undefined {
  const fields = parent !== undefined && (isObjectType(parent) || isInterfaceType(parent)) ? parent.getFields() : undefined;
  return fields?.[field.name.value]?.type;
}

/**
 * The operation's cost (decision 0036, section 5): for every connection on a path, the product of the `first`s of
 * the connections above it, summed. An ownership count also multiplies by ordinary entity list sizes on its path
 * because each returned parent can reach targets outside the selected page.
 */
export function queryCost(document: DocumentNode, schema: GraphQLSchema, variables?: Readonly<Record<string, unknown>>, operationName?: string | null): number {
  const fragments = new Map<string, SelectionSetNode>();
  const fragmentTypes = new Map<string, string | undefined>();
  for (const definition of document.definitions) {
    if (definition.kind !== Kind.FRAGMENT_DEFINITION) continue;
    fragments.set(definition.name.value, definition.selectionSet);
    fragmentTypes.set(definition.name.value, definition.typeCondition.name.value);
  }
  const typeOfName = (name: string | undefined): GraphQLNamedType | undefined => (name === undefined ? undefined : schema.getType(name));
  const costOf = (set: SelectionSetNode, parent: GraphQLNamedType | undefined, multiplier: number, seen: ReadonlySet<string>, connectionParent = multiplier, listMultiplier = 1): number => {
    let total = 0;
    for (const selection of set.selections) {
      if (selection.kind === Kind.FIELD) {
        const output = fieldTypeOf(parent, selection);
        const type = output === undefined ? undefined : getNamedType(output);
        const connection = type !== undefined && type.name.endsWith('Connection');
        const first = connection ? boundedRows(argumentOf(selection, 'first', variables), { default: 50, max: 200 }) : 1;
        const projection = type?.name === 'RelationProjectionConnection';
        const projectionCount = parent?.name === 'RelationProjectionConnection'
          && (selection.name.value === 'fieldCount' || selection.name.value === 'totalCount');
        const relationCount = selection.name.value === RELATION_COUNT_FIELD || selection.name.value === OWNED_LINK_COUNT_FIELD;
        total += projectionCount ? connectionParent * RELATION_COUNT_COST
          : multiplier * (relationCount ? listMultiplier * RELATION_COUNT_COST : projection ? Math.max(1, first) : first);
        if (selection.selectionSet !== undefined) {
          total += costOf(selection.selectionSet, type, multiplier * first, seen, multiplier,
            listMultiplier * entityListRows(schema, parent, output, selection, variables));
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        total += costOf(selection.selectionSet, typeOfName(selection.typeCondition?.name.value) ?? parent, multiplier, seen, connectionParent, listMultiplier);
      } else {
        const name = selection.name.value;
        const held = fragments.get(name);
        if (held === undefined || seen.has(name)) continue;
        total += costOf(held, typeOfName(fragmentTypes.get(name)) ?? parent, multiplier, new Set([...seen, name]), connectionParent, listMultiplier);
      }
    }
    return total;
  };
  const operation = selectedOperation(document, operationName);
  if (operation === undefined) return 0;
  return costOf(operation.selectionSet, schema.getQueryType() ?? undefined, 1, new Set<string>());
}

/** The revision of the schema and every template: what a client refetches its bootstrap when it changes (section 6). */
export function structureRevisionOf(sdl: string, templates: readonly { name: string; body: string }[]): string {
  return sha256Hex(new TextEncoder().encode([sdl, ...templates.map((one) => `${one.name}\u0000${one.body}`)].join('\u0000')));
}

/** Whether a GraphQL error is PostgreSQL's statement timeout or a cancelled statement. */
/** Whether an error is a statement the store cancelled: the executor's own reads raise it as a field's read does. */
function isStatementTimeout(error: unknown): error is Error {
  return error instanceof Error && /canceling statement due to statement timeout|cancelled statement|canceling statement due to user request/iu.test(error.message);
}

/** One answer's JSON size, or its refusal when it is over the response bound. */
function boundResponse(body: MessageBody): MessageBody {
  const bytes = Buffer.byteLength(JSON.stringify(body), 'utf8');
  if (bytes <= MAX_RESPONSE_BYTES) return body;
  return { errors: [{ message: `the response is ${String(bytes)} bytes; the limit is ${String(MAX_RESPONSE_BYTES)}`, extensions: { code: 'TOO_LARGE' } }] };
}

/** The refusal a product without a published manifest answers. */
function missingManifest(folder: string): never {
  throw new GraphqlRefusal('NO_MANIFEST', `${folder}/madarch/catalog.yaml:1: the graph holds no published manifest`, 409);
}

/** The schema one catalogue makes, with the query checked against it and its cost admitted (sections 1, 4 and 5). */
interface CatalogueSource {
  readonly manifest: KindsManifest;
  /** The publication the manifest was read at, when the caller knows it; no revision derives the schema uncached. */
  readonly revision?: string;
  /** Whether the revision covers the whole published catalogue, templates included. */
  readonly fingerprint?: boolean;
}

interface Prepared {
  readonly manifest: KindsManifest;
  readonly revision: string | undefined;
  readonly fingerprint: boolean;
  readonly published: ReturnType<typeof publishedManifestOf>;
  readonly sdl: string;
  readonly schema: GraphQLSchema;
}

function prepare(source: CatalogueSource, document: DocumentNode, operation: GraphqlOperation): Prepared {
  const model = modelOf(source.manifest, source.revision);
  const { published, sdl, schema } = model;
  const invalid = validate(schema, document);
  if (invalid.length > 0) throw new GraphRefusal('/query', 'operation using declared fields and typed arguments', operation.query);
  const selected = selectedOperation(document, operation.operationName);
  if (selected === undefined) throw new GraphRefusal('/operationName', 'one selected operation', operation.operationName ?? null);
  const variables = getVariableValues(schema, selected.variableDefinitions ?? [], operation.variables ?? {});
  if (variables.errors !== undefined) throw new GraphRefusal('/variables', 'values matching the operation variable definitions', operation.variables ?? {});
  const cost = queryCost(document, schema, variables.variableValues.coerced, operation.operationName);
  if (cost > MAX_NODES) throw new GraphqlRefusal('LIMIT_NODES', `the query costs ${String(cost)} nodes; the limit is ${String(MAX_NODES)}`);
  return { manifest: source.manifest, revision: source.revision, fingerprint: source.fingerprint === true, published, sdl, schema };
}

/**
 * The product's templates for one operation (ALX-2181): read in this page's snapshot the first time, and answered from the
 * cache after that. The key names the catalogue's own revision **and** the revision of the template entities read in the
 * same snapshot: a template's body is the graph's fact, so editing it moves no publication fingerprint, and a key that
 * named only the publication answered the old body even after a reload (the review of ALX-2200, finding 6).
 */
async function templatesFor(tx: import('../sql-driver.js').SqlExecutor, prepared: Prepared): Promise<Awaited<ReturnType<typeof readPublishedTemplates>>> {
  const templates = await templateAssertionsRevision(tx, prepared.manifest);
  const key = `${prepared.manifest.file}\u0000${prepared.revision ?? ''}\u0000${templates}\u0000${SCHEMA_GENERATOR_VERSION}`;
  const held = templateCache.get(key);
  if (held !== undefined) return held;
  const read = await readPublishedTemplates(tx, prepared.manifest);
  templateCache.set(key, read);
  while (templateCache.size > MODELS_HELD) templateCache.delete(templateCache.keys().next().value!);
  return read;
}

function selectsField(document: DocumentNode, names: readonly string[]): boolean {
  let found = false;
  visit(document, {
    Field(field) {
      if (names.includes(field.name.value)) found = true;
    },
  });
  return found;
}

const SEARCH_PLANNER_SETTINGS = ['min_parallel_table_scan_size', 'parallel_setup_cost', 'parallel_tuple_cost'] as const;

async function withSerialReads<T>(tx: OuterTransaction, read: (serial: OuterTransaction, querySearch: OuterTransaction['query']) => Promise<T>, signal?: AbortSignal): Promise<T> {
  // One connection, one statement at a time: resolvers of one level run together.
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;
  const enqueue = async <V>(work: () => Promise<V>): Promise<V> => {
    signal?.throwIfAborted();
    const run = queue.then(() => {
      signal?.throwIfAborted();
      if (closed) throw new Error('The GraphQL snapshot has stopped accepting reads.');
      return work();
    });
    queue = run.catch(() => undefined);
    return await run;
  };
  const query: OuterTransaction['query'] = <Row extends object>(sql: string, params?: readonly unknown[]) => enqueue(() => withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
    span.setAttribute('db.sql.bytes', Buffer.byteLength(sql));
    const result = await tx.query<Row>(sql, params);
    span.setAttribute('db.rows', result.rows.length);
    return result;
  }));
  const querySearch: OuterTransaction['query'] = <Row extends object>(sql: string, params?: readonly unknown[]) => enqueue(async () => {
    // Heap estimates exclude out-of-line text. Apply the parallel scan costs to this statement alone.
    const { rows: [previous] } = await tx.query<Record<string, string>>(
      `SELECT ${SEARCH_PLANNER_SETTINGS.map(name => `current_setting('${name}') AS ${name}`).join(', ')}`);
    await tx.query(`SELECT ${SEARCH_PLANNER_SETTINGS.map(name => `set_config('${name}', '0', true)`).join(', ')}`);
    // A failed SQL statement aborts the snapshot, so its transaction-local settings roll back with it.
    const result = await tx.query<Row>(sql, params);
    await tx.query(`SELECT ${SEARCH_PLANNER_SETTINGS.map((name, index) => `set_config('${name}', $${index + 1}, true)`).join(', ')}`,
      SEARCH_PLANNER_SETTINGS.map(name => previous![name]));
    return result;
  });
  const transaction = new Proxy(tx, {
    get(target, property, receiver) {
      if (property === 'query') return query;
      const held = Reflect.get(target, property, receiver) as unknown;
      return typeof held === 'function' ? (held as (...args: unknown[]) => unknown).bind(target) : held;
    },
  });
  try {
    return await read(transaction, querySearch);
  } finally {
    closed = true;
    await queue;
  }
}

function admittedDocument(operation: GraphqlOperation): DocumentNode {
  let document: DocumentNode;
  try { document = parse(operation.query); } catch {
    throw new GraphRefusal('/query', 'GraphQL operation text', operation.query);
  }
  const depth = queryDepth(document, operation.operationName);
  if (depth > MAX_DEPTH) throw new GraphqlRefusal('LIMIT_DEPTH', `the query is ${String(depth)} levels deep; the limit is ${String(MAX_DEPTH)}`);
  const aliases = queryAliases(document, operation.operationName);
  if (aliases > MAX_ALIASES) throw new GraphqlRefusal('LIMIT_ALIASES', `the query holds ${String(aliases)} aliases; the limit is ${String(MAX_ALIASES)}`);
  return document;
}

/** Resolves a published render section and reads every cursor in the same graph snapshot. */
export async function readErdProjection(owner: DatabaseOwner, product: GraphqlProduct, request: {
  readonly entity: string; readonly section: string; readonly lang?: string;
  readonly role?: string; readonly params?: Readonly<Record<string, string>>;
}): Promise<{ section: ComposedSection; entity: { id: string; label: string }; edges: readonly unknown[] } | undefined> {
  return await owner.transaction('snapshot', tx => withSerialReads(tx, async serial => {
    await serial.query("SELECT set_config('statement_timeout', $1, true)", [String(product.deadlineMs ?? DEADLINE_MS)]);
    const source = await readPublishedManifestWithRevision(tx, {}, product.manifests) ?? missingManifest(product.folder);
    const model = modelOf(source.manifest, source.revision);
    const context = new ReadContext(serial, source.manifest, model.published, product.folder, request.lang, '', templatesOf([], new Map()), [], new Map(), [], undefined, undefined, {}, undefined, undefined, source.revision);
    const entityQuery = parse('query DiagramEntity($id: ID!) { entity(id: $id) { id kind label } }');
    const found = await executeRead({ schema: model.schema, document: entityQuery, variableValues: { id: request.entity }, contextValue: context, fieldResolver: context.resolve });
    if (found.errors?.length) throw found.errors[0]!;
    const entity = found.data?.['entity'] as { id: string; kind: string; label: string } | null | undefined;
    if (entity == null) return undefined;
    const { templates, files } = await templatesFor(tx, { ...model, manifest: source.manifest, revision: source.revision, fingerprint: true });
    const composition = composePage(templateBootstrap(templates), { ...entity, lang: request.lang, role: request.role, params: request.params }, request.section);
    const section = composition.sections[0];
    if (section?.component !== 'diagram' || section.params['variant'] !== 'erd') return undefined;
    const file = files.find(file => section.file === `templates/${file.name}.yaml`)?.file ?? section.file ?? 'templates';
    const location = `${resolve(product.folder, file)}:${section.line}`;
    if (composition.findings.length > 0) {
      throw new GraphqlRefusal('BAD_INPUT', `${location}: ${composition.findings.map(finding => finding.message).join('; ')}`);
    }
    if (composition.operation === '') throw new Error(`${location}: the diagram must read one root relationProjection`);
    const document = admittedDocument({ query: composition.operation });
    const problem = erdProjectionProblem(document, section, composition.variables);
    if (problem !== undefined) throw new Error(`${location}: ${problem}`);
    const operation = { query: composition.operation, variables: sectionPageVariables(composition, section.id, null) };
    prepare(source, document, operation);
    const edges = await collectProjection(async after => await withSpan('diagram.projection.page', {}, async () => {
      const answer = await executeRead({
        schema: model.schema, document, variableValues: sectionPageVariables(composition, section.id, after),
        contextValue: context, fieldResolver: context.resolve,
      });
      if (answer.errors?.length) throw answer.errors[0]!;
      const bounded = boundResponse({ data: answer.data });
      if (bounded.errors?.length) throw new GraphqlRefusal('TOO_LARGE', bounded.errors[0]!.message);
      return (bounded.data as Record<string, unknown> | undefined)?.[section.alias];
    }));
    return { section, entity, edges };
  }));
}

/** Runs one operation against the product's graph: the schema, the admission, one snapshot, the resolvers. */
export async function executeGraphql(owner: DatabaseOwner, product: GraphqlProduct, operation: GraphqlOperation): Promise<GraphqlAnswer> {
  const deadlineMs = product.deadlineMs ?? DEADLINE_MS;
  let document: DocumentNode;
  try {
    document = admittedDocument(operation);
  } catch (error) {
    if (error instanceof GraphRefusal) return inputRefusal(error);
    if (error instanceof GraphqlRefusal) return { status: error.status, body: { errors: [{ message: error.message, extensions: { code: error.code } }] } };
    throw error;
  }
  let backend: number | undefined;
  // A caller that holds the manifest is admitted before the snapshot: a refusal costs no connection.
  let prepared: Prepared | undefined;
  if (product.manifest !== undefined) {
    try {
      prepared = prepare({ manifest: product.manifest }, document, operation);
    } catch (error) {
      if (error instanceof GraphRefusal) return inputRefusal(error);
      if (error instanceof GraphqlRefusal) return { status: error.status, body: { errors: [{ message: error.message, extensions: { code: error.code } }] } };
      if (error instanceof SchemaRefusal) return { status: 400, body: { errors: [{ message: error.message }] } };
      throw error;
    }
  }
  const refusal = new AbortController();
  const work = owner.transaction('snapshot', tx => withSerialReads(tx, async (serial, querySearch) => {
    await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
      const sql = "SELECT set_config('statement_timeout', $1, true)";
      span.setAttribute('db.sql.bytes', Buffer.byteLength(sql));
      const result = await tx.query(sql, [String(deadlineMs)]);
      span.setAttribute('db.rows', result.rows.length);
      return result;
    });
    const pid = await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
      const sql = 'SELECT pg_backend_pid() AS pid';
      span.setAttribute('db.sql.bytes', Buffer.byteLength(sql));
      const result = await tx.query<{ pid: number }>(sql);
      span.setAttribute('db.rows', result.rows.length);
      return result;
    });
    backend = Number(pid.rows[0]?.pid);
    // The manifest is read inside the operation's snapshot, with the catalogue's own revision: a publication between
    // the schema and the data would otherwise answer a query whose fields the rows no longer match (ALX-2181).
    let see: NonNullable<typeof prepared>;
    let templates: Awaited<ReturnType<typeof readPublishedTemplates>>;
    try {
      if (prepared !== undefined) {
        see = prepared;
      } else {
        const published = await readPublishedManifestWithRevision(tx, {}, product.manifests);
        see = prepare(published ?? missingManifest(product.folder), document, operation);
      }
      // Template fields follow the same graph snapshot as the rest of the operation (ALX-2181).
      templates = selectsField(document, ['bootstrap', 'templateFindings', 'template'])
        ? await templatesFor(tx, see) : { templates: templatesOf([], new Map()), files: [], findings: [] };
    } catch (error) {
      // A statement timeout is the operation's wherever it is raised: a read the page makes before its fields answers
      // TIMEOUT as they do, never a server error.
      if (isStatementTimeout(error)) throw new GraphqlRefusal('TIMEOUT', `the query did not finish within ${String(deadlineMs)} ms`, 200);
      throw error;
    }
    const { manifest, published, sdl, schema } = see;
    const structure = structureRevisionOf(sdl, templates.templates.templates);
    const context = new ReadContext(serial, manifest, published, product.folder, operation.lang, structure, templates.templates, templates.files, new Map(templates.templates.templates.map((one) => [one.name, one.body])), templates.findings, product.readText, product.logs, {}, product.sourceProduct, product.readPinnedText, see.revision, querySearch);
    const result = await execute({
      schema,
      document,
      variableValues: operation.variables,
      operationName: operation.operationName ?? undefined,
      contextValue: context,
      abortSignal: refusal.signal,
      fieldResolver: async (...args) => {
        refusal.signal.throwIfAborted();
        try {
          return await context.resolve(...args);
        } catch (error) {
          // An input refusal discards all data. Stop execution immediately, even under a nullable parent.
          // The snapshot waits only for the SQL already on its connection.
          if (error instanceof GraphRefusal) refusal.abort(error);
          throw error;
        }
      },
    });
    // A statement timeout or a cancellation is the operation's, not a field's: the transaction rolls back and the
    // answer is one TIMEOUT error with no data.
    if (result.errors?.some((error) => isStatementTimeout(error)) === true) throw new GraphqlRefusal('TIMEOUT', `the query did not finish within ${String(deadlineMs)} ms`, 200);
    return result;
  }, refusal.signal));
  // A deadline of the executor's own, beside the statement timeout: when it passes, the backend's statement is
  // cancelled and the transaction is awaited to its rollback, so nothing of the operation keeps running.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { expired = true; reject(new GraphqlRefusal('TIMEOUT', `the query did not finish within ${String(deadlineMs)} ms`, 200)); }, deadlineMs);
  });
  work.catch(() => undefined);
  try {
    const result = await Promise.race([work, deadline]);
    refusal.signal.throwIfAborted();
    if (result.errors !== undefined && result.errors.length > 0) {
      return {
        status: 200,
        body: boundResponse({
          ...(result.data === undefined ? {} : { data: result.data }),
          errors: result.errors.map(error => {
            const path = error.path === undefined ? '/query' : `/${error.path.join('/')}`;
            log.error('GraphQL field read failed', { path }, error.originalError ?? error);
            return { message: 'The graph read failed.', extensions: { code: 'FAILED', path } };
          }),
        }),
      };
    }
    return { status: 200, body: boundResponse({ data: result.data }) };
  } catch (error) {
    const known = refusal.signal.reason as unknown;
    if (expired) {
      if (backend !== undefined) await owner.run(async (tx) => { await withSpan('db.query', { 'db.system': 'postgres' }, async (span) => {
        const sql = 'SELECT pg_cancel_backend($1)';
        span.setAttribute('db.sql.bytes', Buffer.byteLength(sql));
        const result = await tx.query(sql, [backend]);
        span.setAttribute('db.rows', result.rows.length);
        return result;
      }); }).catch(() => undefined);
      await work.catch(() => undefined);
    }
    if (known instanceof GraphRefusal) return inputRefusal(known);
    if (error instanceof GraphRefusal) return inputRefusal(error);
    if (error instanceof GraphqlRefusal) return { status: error.status, body: { errors: [{ message: error.message, extensions: { code: error.code } }] } };
    if (error instanceof SchemaRefusal) return { status: 400, body: { errors: [{ message: error.message }] } };
    log.error('GraphQL operation failed', {}, error);
    return { status: 500, body: { errors: [{ message: 'The graph read failed.', extensions: { code: 'FAILED', path: '/query' } }] } };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
