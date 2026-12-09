/** Catalogue-generated request contracts, shared by MCP and HTTP (0039 items 7 and 30). */
import { z } from 'zod';
import { byCodePoint } from '../model/order.js';
import type { FieldContract, GraphContract, VertexContract } from './contract.js';
import { fits, GraphRefusal } from './validation.js';
import { validateFieldValue } from './value-validation.js';

export const text = z.string().min(1);
const words = z.string().optional();
const instant = z.iso.datetime({ offset: true });
const reference: z.ZodType = z.lazy(() => z.strictObject({
  kind: text, key: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  uid: z.uuid().optional(), keyEdges: z.record(text, reference).optional(),
}));
const locator = z.strictObject({
  path: text.optional(), commit: text.optional(), digest: text.optional(),
  lineStart: z.int().min(0).optional(), lineEnd: z.int().min(0).optional(),
  columnStart: z.int().min(0).optional(), columnEnd: z.int().min(0).optional(),
  start: z.int().min(0).optional(), end: z.int().min(0).optional(),
}).refine(value => [['lineStart', 'lineEnd'], ['columnStart', 'columnEnd'], ['start', 'end']].every(([a,b]) => {
  const held = value as Record<string, number | string | undefined>;
  return typeof held[a!] !== 'number' || typeof held[b!] !== 'number' || (held[a!] as number) <= (held[b!] as number);
}), 'ordered locator interval');
export const evidence = z.array(z.strictObject({ target: reference, relation: z.string().optional(), locator: locator.optional() })).min(1);
export const operationOptions = {
  preconditions: z.array(z.strictObject({ uid: z.uuid(), recordedSequence: z.string().min(1).refine(value => [...value].every(point => point >= '0' && point <= '9'), 'decimal sequence').meta({ pattern: '^[0-9]+$' }) })).optional(),
  contractVersion: text.optional(),
};
export const resolveDisputeRequest = z.strictObject({
  operationKey: text, questionUid: z.uuid(), chosenAssertionUid: z.uuid(),
  expectedCandidates: z.array(z.uuid()).min(2).refine(value => new Set(value).size === value.length, 'unique candidate identifiers').meta({ uniqueItems: true }),
  rationale: text, evidence,
});

const decisionOptions = { ...operationOptions, operationKey: text, reason: text, evidence };
export const mergeDuplicatesRequest = z.strictObject({
  ...decisionOptions,
  kind: text,
  members: z.tuple([z.uuid(), z.uuid()]).refine(([left, right]) => left !== right, 'two distinct member identifiers').meta({ uniqueItems: true }),
  edges: z.array(text),
  decision: z.enum(['sure', 'unsure']),
});
export const unmergeRequest = z.strictObject({
  ...decisionOptions,
  mergeUid: z.uuid(),
  allocations: z.array(z.strictObject({
    assertionUid: z.uuid(), memberUid: z.uuid(), direction: z.enum(['from', 'to']).optional(),
  })).optional(),
});

/** The generated JSON Schema and runtime parser come from this same declaration. */
export function parseRequest<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  if (schema instanceof z.ZodUnion && input !== null && typeof input === 'object' && !Array.isArray(input)) {
    const held = input as Record<string, unknown>;
    const options = schema.options as z.ZodType[];
    const selected = options.find(option => {
      if (!(option instanceof z.ZodObject)) return false;
      const shape = option.shape;
      const tags = Object.entries(shape).filter(([, type]) => type instanceof z.ZodLiteral);
      return tags.length > 0 ? tags.some(([key, type]) => type.safeParse(held[key]).success)
        : Object.keys(shape).some(key => key in held && shape[key] instanceof z.ZodUnion);
    });
    if (selected !== undefined) return parseRequest(selected, input) as z.infer<T>;
  }
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues.find(issue => issue.code === 'unrecognized_keys') ?? parsed.error.issues[0]!;
  const parts = [...issue.path];
  if (issue.code === 'unrecognized_keys') parts.push(issue.keys[0]!);
  let actual = input;
  for (const part of parts) actual = actual !== null && typeof actual === 'object' ? (actual as Record<PropertyKey, unknown>)[part] : undefined;
  const path = parts.map(part => `/${String(part).replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');
  throw new GraphRefusal(path, issue.message, actual === undefined ? null : actual);
}

/**
 * Formats the server registers itself (src/graph/value-types.ts). A client knows
 * only the standard formats, so the advertised schema states the same refusal as
 * a portable constraint. Runtime validation keeps the server format.
 */
const PORTABLE_FORMATS: Readonly<Record<string, Record<string, unknown>>> = {
  // Git stores any C string as a remote (builtin/remote.c), so every value without NUL.
  'git-remote': { pattern: '^[^\\u0000]*$' },
};

const SCHEMA_MAPS = ['$defs', 'definitions', 'properties', 'patternProperties', 'dependentSchemas'] as const;
const SCHEMA_LISTS = ['allOf', 'anyOf', 'oneOf', 'prefixItems'] as const;
const SCHEMA_VALUES = ['items', 'contains', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems', 'propertyNames', 'not', 'if', 'then', 'else', 'contentSchema'] as const;

function portableChild(schema: unknown, lean: boolean): unknown {
  return schema !== null && typeof schema === 'object' && !Array.isArray(schema)
    ? portableSchema(schema as Record<string, unknown>, lean) : schema;
}

/** Copy a schema, stating each server-only format as a constraint its clients understand. */
function portableSchema(schema: Record<string, unknown>, lean: boolean): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...schema };
  for (const name of SCHEMA_MAPS) {
    const map = copy[name];
    if (map !== null && typeof map === 'object' && !Array.isArray(map)) {
      copy[name] = Object.fromEntries(Object.entries(map).map(([key, child]) => [key, portableChild(child, lean)]));
    }
  }
  for (const name of SCHEMA_LISTS) {
    const list = copy[name];
    if (Array.isArray(list)) copy[name] = list.map(child => portableChild(child, lean));
  }
  for (const name of SCHEMA_VALUES) if (name in copy) copy[name] = portableChild(copy[name], lean);
  const format = copy['format'];
  // The standard UUID format and the object-key type already state these constraints.
  // This only affects discovery; the original parser still checks the submitted value.
  if (lean && format === 'uuid') delete copy['pattern'];
  if (lean && JSON.stringify(copy['propertyNames']) === '{"type":"string"}') delete copy['propertyNames'];
  const substitute = typeof format === 'string' ? PORTABLE_FORMATS[format] : undefined;
  if (substitute !== undefined) {
    delete copy['format'];
    for (const [name, constraint] of Object.entries(substitute)) {
      if (!(name in copy)) copy[name] = constraint;
      else copy['allOf'] = [...(Array.isArray(copy['allOf']) ? copy['allOf'] : []), { [name]: constraint }];
    }
  }
  return copy;
}

export function inputSchema(schema: z.ZodType, valueTypes?: GraphContract['valueTypes'], compact = false, lean = false): Record<string, unknown> {
  const { $defs, ...root } = z.toJSONSchema(schema, { io: 'input', ...(compact ? { reused: 'ref' as const } : {}) });
  // Keep the tool schema self-contained, including references between catalogue value types.
  const definitions = { ...$defs };
  for (const [name, type] of Object.entries(valueTypes ?? {}).sort(([a], [b]) => byCodePoint(a, b))) {
    definitions[`value:${name}`] = type.schema;
  }
  return portableSchema({ type: 'object', ...root, ...(Object.keys(definitions).length === 0 ? {} : { $defs: definitions }) }, lean);
}

/** JSON Schema has no numeric bound for decimal strings; express each permitted prefix explicitly. */
function boundedDecimalPattern(bound: string): string {
  const shorter = Array.from({ length: bound.length - 1 }, (_, at) => at === 0 ? '[0-9]' : `[1-9][0-9]{${String(at)}}`);
  const prefixes: string[] = [];
  for (let at = 0; at < bound.length; at++) {
    const lower = at === 0 ? 1 : 0;
    const upper = Number(bound[at]) - 1;
    if (upper < lower) continue;
    prefixes.push(`${bound.slice(0, at)}[${String(lower)}-${String(upper)}][0-9]{${String(bound.length - at - 1)}}`);
  }
  return [...shorter, ...prefixes, bound].join('|');
}
const bigintPattern = `^(?:0*(${boundedDecimalPattern('9223372036854775807')})|-0*(${boundedDecimalPattern('9223372036854775808')}))$`;

function alternatives(schemas: z.ZodType[]): z.ZodType {
  return schemas.length === 0 ? z.never() : schemas.length === 1 ? schemas[0]! : z.union(schemas);
}

function catalogueField(contract: GraphContract, field: FieldContract): z.ZodType {
  let schema: z.ZodType;
    switch (field.type) {
      case 'text': schema = z.string(); break;
      case 'integer': schema = z.int32({ error: field.type }); break;
      case 'bigint': schema = z.union([z.int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.string().refine(value => fits(field, value), 'signed 64-bit integer').meta({ pattern: bigintPattern })]); break;
      case 'boolean': schema = z.boolean(); break;
      case 'timestamp': schema = instant; break;
      case 'json': schema = z.json(); break;
    }
  schema = schema.refine(value => {
    try { validateFieldValue(contract, field, value); return true; } catch { return false; }
  }, field.valueType ?? field.type);
  const typeId = field.valueType === undefined ? undefined : contract.valueTypes?.[field.valueType]?.schema.$id;
  // Zod emits the storage shape. Value constraints apply in addition to that shape.
  const constraints = [
    ...(typeof typeId === 'string' ? [{ $ref: typeId }] : []),
    ...(field.schema === undefined ? [] : [field.schema]),
  ];
  if (constraints.length > 0) schema = schema.meta({ allOf: constraints });
  return field.nullable === true ? schema.nullable() : schema;
}

/** Strict field names and the same value constraints used by the graph writer. */
export function catalogueFields(contract: GraphContract, declared: readonly FieldContract[], required: boolean): z.ZodType {
  return z.strictObject(Object.fromEntries(declared.map(field => [
    field.name, required && field.nullable !== true ? catalogueField(contract, field) : catalogueField(contract, field).optional(),
  ])));
}

export function catalogueRequests(contract: GraphContract) {
  const keys = new Map<string, z.ZodType>();
  const keyOf = (kind: VertexContract): z.ZodType => {
    const held = keys.get(kind.name);
    if (held !== undefined) return held;
    const key = z.lazy(() => fields(kind.fields.filter(field => kind.key.includes(field.name)), true));
    keys.set(kind.name, key);
    return key;
  };
  function fields(declared: readonly FieldContract[], required: boolean): z.ZodType {
    return catalogueFields(contract, declared, required);
  }
  // Endpoint identities can lead back to one another through key edges. Keep one
  // lazy schema per kind so JSON Schema can refer to the same node on every path.
  const keyEdgesByKind = new Map(contract.vertex.map(kind => {
    const schema = z.lazy(() => {
      const roles = (kind.keyEdges ?? []).map(role => {
        const edge = contract.edge.find(edge => edge.name === role.edge);
        return [role.role, end(edge === undefined ? [] : role.direction === 'from' ? edge.to : edge.from, true)];
      });
      return z.strictObject(Object.fromEntries(roles));
    });
    return [kind.name, schema];
  }));
  const uid = z.uuid();
  const emptyKey = z.strictObject({});
  const endpoints = contract.vertex.map(kind => {
    const tag = z.literal(kind.name);
    const keyEdges = keyEdgesByKind.get(kind.name)!;
    const natural = z.strictObject({ kind: tag, key: keyOf(kind), keyEdges: (kind.keyEdges?.length ?? 0) > 0 ? keyEdges : keyEdges.optional() });
    return {
      name: kind.name,
      internal: z.union([natural, z.strictObject({ kind: tag, uid, key: emptyKey })]),
      external: z.union([natural, z.strictObject({ kind: tag, id: uid })]),
    };
  });
  const endSchemas = new Map<string, z.ZodType>();
  const end = (allowed: readonly string[], internal = false): z.ZodType => {
    const any = allowed.includes('any');
    const key = JSON.stringify([internal, any ? ['any'] : [...allowed].sort(byCodePoint)]);
    const held = endSchemas.get(key);
    if (held !== undefined) return held;
    const schema = alternatives(endpoints
      .filter(kind => any || allowed.includes(kind.name))
      .map(kind => internal ? kind.internal : kind.external));
    endSchemas.set(key, schema);
    return schema;
  };
  const attachedEdge = alternatives(contract.edge.map(kind => z.strictObject({
    kind: z.literal(kind.name), from: end(kind.from, true), to: end(kind.to, true),
    ...(kind.repeats ? { discriminator: text } : {}), values: fields(kind.fields, false).optional(),
  })));
  const attachedEdges = z.array(attachedEdge).optional();
  const vertices = contract.vertex.map(kind => {
    const attributes = kind.fields.filter(field => !kind.key.includes(field.name));
    const identity = { kind: z.literal(kind.name), key: keyOf(kind).optional(), keyEdges: keyEdgesByKind.get(kind.name)!.optional(), id: uid.optional() };
    const identified = (value: { key?: unknown; keyEdges?: unknown; id?: unknown }) => value.id !== undefined || (((kind.key.length === 0 && (kind.keyEdges?.length ?? 0) === 0) || value.key !== undefined) && ((kind.keyEdges?.length ?? 0) === 0 || value.keyEdges !== undefined));
    return {
      put: z.strictObject({ ...identity, edges: attachedEdges, values: kind.key.length > 0 || (kind.keyEdges?.length ?? 0) > 0 ? fields(attributes, false) : fields(attributes, false).refine(value => Object.keys(value as object).length > 0, 'at least one declared field').meta({ minProperties: 1 }), evidence, words, ...operationOptions }).refine(identified, { path: ['key'], message: 'key or id' }).meta(kind.key.length === 0 ? {} : { anyOf: [{ required: ['key'] }, { required: ['id'] }] }),
      retract: z.strictObject({ ...identity, fields: z.array(z.enum(attributes.map(field => field.name))).min(1).optional() }).refine(identified, { path: ['key'], message: 'key or id' }).meta(kind.key.length === 0 ? {} : { anyOf: [{ required: ['key'] }, { required: ['id'] }] }),
      authored: (action: string) => z.strictObject({ uid: text.optional(), values: action === 'create' && kind.fields.some(field => field.nullable !== true) ? fields(kind.fields, true) : fields(kind.fields, action === 'create').optional(), words, ifRevision: text.optional(), recordUnchanged: z.boolean().optional() }),
      kind: kind.name,
    };
  });
  const edges = contract.edge.map(kind => {
    const shape = { kind: z.literal(kind.name), from: end(kind.from), to: end(kind.to), ...(kind.repeats ? { discriminator: text } : {}) };
    return { put: z.strictObject({ ...shape, values: fields(kind.fields, false).optional(), evidence, words, ...operationOptions }), retract: z.strictObject(shape) };
  });
  return {
    put_entity: alternatives(vertices.map(kind => kind.put)),
    put_edge: alternatives(edges.map(kind => kind.put)),
    retract: z.union([
      z.strictObject({ entity: alternatives(vertices.map(kind => kind.retract)), evidence, words, ...operationOptions }),
      z.strictObject({ edge: alternatives(edges.map(kind => kind.retract)), evidence, words, ...operationOptions }),
    ]),
    authored(kind: string, action: string, fields?: readonly FieldContract[]): z.ZodType {
      const held = vertices.find(vertex => vertex.kind === kind);
      if (held === undefined) throw new GraphRefusal('/kind', 'declared kind', kind);
      if (fields === undefined) return held.authored(action);
      return z.strictObject({ uid: text.optional(), values: action === 'create' && fields.some(field => field.nullable !== true) ? catalogueFields(contract, fields, true) : catalogueFields(contract, fields, action === 'create').optional(), words, ifRevision: text.optional(), recordUnchanged: z.boolean().optional() });
    },
    kinds: z.enum(contract.vertex.map(kind => kind.name)),
  };
}

/** Kind-independent tools use closed envelopes; GraphQL validates its operation against the catalogue SDL. */
/** Runtime parsing accepts a revision string so a stale revision can be refused in the read snapshot. */
export function developmentRequests(revision?: string) {
  const withoutNull = (value: string) => !value.includes('\0');
  const nullError = 'text cannot contain a null character';
  const common = {
    contractVersion: revision === undefined ? text : z.literal(revision),
    lang: text.refine(withoutNull, nullError).optional(),
    limit: z.int().min(1).max(200).default(50),
  };
  const subject = { ...common, entity: z.uuid() };
  const depth = z.int().min(1).max(200);
  const withinLimit = (input: { depth: number; limit: number }) => input.depth <= input.limit;
  const depthError = { path: ['depth'], message: 'depth must be at most limit' };
  return {
    impact: z.strictObject({ ...subject, depth }).refine(withinLimit, depthError),
    owner: z.strictObject(subject),
    dependencies: z.strictObject({ ...subject, direction: z.enum(['out', 'in']), depth: depth.default(1) }).refine(withinLimit, depthError),
    search: z.strictObject({ ...common, text: z.string().trim().min(1).refine(withoutNull, nullError).meta({ pattern: '\\S' }), kinds: z.array(text).min(1).optional() }),
  };
}

type DevelopmentSchemas = ReturnType<typeof developmentRequests>;
export type DevelopmentTool = keyof DevelopmentSchemas;
export type DevelopmentRequest = {
  [Tool in DevelopmentTool]: { readonly tool: Tool } & z.infer<DevelopmentSchemas[Tool]>;
}[DevelopmentTool];

const developmentEndpoints = { from: z.uuid(), to: z.uuid() };
export const developmentLinkSchema = z.strictObject({
  uid: z.uuid(),
  kind: text,
  ...developmentEndpoints,
  projectedEnds: z.strictObject(developmentEndpoints).optional().describe(
    'Effective traversal endpoints when either stored endpoint is projected. Map each physical endpoint to the value on the same side.',
  ),
  assertions: z.array(z.strictObject({
    uid: z.uuid(), property: text, source: z.uuid(), recordedAt: instant, validFrom: instant,
  })),
});
export type DevelopmentLinkProof = z.infer<typeof developmentLinkSchema>;

const developmentSchemas = developmentRequests();

export function isDevelopmentTool(name: string): name is DevelopmentTool {
  return Object.hasOwn(developmentSchemas, name);
}

export function parseDevelopmentRequest(tool: DevelopmentTool, input: unknown): DevelopmentRequest {
  switch (tool) {
    case 'impact': return { tool, ...parseRequest(developmentSchemas.impact, input) };
    case 'owner': return { tool, ...parseRequest(developmentSchemas.owner, input) };
    case 'dependencies': return { tool, ...parseRequest(developmentSchemas.dependencies, input) };
    case 'search': return { tool, ...parseRequest(developmentSchemas.search, input) };
  }
}

export const readRequests = {
  graph_schema: z.strictObject({
    kinds: z.array(text).optional(),
    edges: z.array(text).optional(),
    cursor: text.optional(),
    limit: z.int().min(1).max(500).optional(),
  }),
  graph_query: z.strictObject({ query: text, variables: z.record(z.string(), z.json()).nullable().optional(), operationName: text.nullable().optional(), lang: text.optional() }),
  render_diagram: z.strictObject({ entity: text, format: z.enum(['likec4', 'mermaid', 'archify']).optional(), depth: z.literal(1).optional(), aggregateAbove: z.int().min(1).optional(), lang: text.optional() }),
};

/** Wire shapes for discovery. Dispatch still validates the selected kind with catalogueRequests. */
export const authoredDiscoveryRequests = (() => {
  const key = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
  const values = z.record(z.string(), z.unknown());
  const parent: z.ZodType = z.lazy(() => z.union([
    z.strictObject({ kind: text, key, keyEdges: z.record(text, parent).optional() }),
    z.strictObject({ kind: text, uid: z.uuid(), key: z.strictObject({}) }),
  ]));
  const natural = { kind: text, key, keyEdges: z.record(text, parent).optional() };
  const endpoint = z.union([z.strictObject(natural), z.strictObject({ kind: text, id: z.uuid() })]);
  const edge = { kind: text, from: endpoint, to: endpoint, discriminator: text.optional() };
  const vertex = { ...natural, key: key.optional(), id: z.uuid().optional() };
  const operation = { evidence, words, ...operationOptions };
  return {
    put_entity: z.strictObject({
      ...vertex, values, ...operation,
      edges: z.array(z.strictObject({
        ...edge, from: reference, to: reference, values: values.optional(),
      })).optional(),
    }),
    put_edge: z.strictObject({ ...edge, values: values.optional(), ...operation }),
    retract: z.strictObject({
      entity: z.strictObject({ ...vertex, fields: z.array(text).min(1).optional() }).optional(),
      edge: z.strictObject(edge).optional(),
      ...operation,
    }).meta({ oneOf: [{ required: ['entity'] }, { required: ['edge'] }] }),
  };
})();
