import {
  EVENT_LIST_CATEGORIES,
  EVENT_LIST_CURSOR,
  EVENT_LIST_LIMIT,
  EVENT_LIST_OUTCOMES,
  EVENT_LIST_OPERATIONS,
  EVENT_LIST_SNAPSHOT,
  EVENT_SEARCH_LIMIT,
  EVENT_TRACE_ID_LIMIT,
  GRAPH_COUNTS_MAX_COLLECTIONS,
  GRAPH_READ_MAX_IDS,
  GRAPH_READ_MAX_REQUEST_LIMIT,
  GRAPH_WRITE_ACTIONS,
  GRAPH_WRITE_LIMITS,
  GRAPH_WRITE_PATTERNS,
} from "@madarch/contract-graph/operations";
import { MAX_JSON_DEPTH, jsonDictionary, jsonValueDefinitions, jsonValueRef } from "@madarch/plugin-api";

const payloadDepth = MAX_JSON_DEPTH - 4;
const nonEmpty = { type: "string", minLength: 1 } as const;

export const eventsListSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: nonEmpty,
    technical: { type: "boolean" },
    category: { type: "string", enum: EVENT_LIST_CATEGORIES },
    outcome: { type: "string", enum: EVENT_LIST_OUTCOMES },
    operation: { type: "string", enum: EVENT_LIST_OPERATIONS },
    actor: nonEmpty,
    runId: nonEmpty,
    via: nonEmpty,
    until: nonEmpty,
    topic: nonEmpty,
    entityType: nonEmpty,
    entityId: nonEmpty,
    search: { type: "string", maxLength: EVENT_SEARCH_LIMIT },
    since: { type: "string", minLength: 1 },
    cursor: { type: "string", pattern: EVENT_LIST_CURSOR.source },
    afterSnapshot: { type: "string", pattern: EVENT_LIST_SNAPSHOT.source },
    limit: { type: "integer", minimum: 1, maximum: EVENT_LIST_LIMIT },
  },
} as const;

export const eventsCatalogSchema = {
  type: "object",
  additionalProperties: false,
  properties: {},
} as const;

export const countsSchema = {
  type: "object",
  additionalProperties: false,
  required: ["collections"],
  properties: {
    withRevision: { type: "boolean" },
    collections: {
      type: "array",
      items: nonEmpty,
      maxItems: GRAPH_COUNTS_MAX_COLLECTIONS,
    },
  },
} as const;

export const readSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ids: { type: "array", items: nonEmpty, maxItems: GRAPH_READ_MAX_IDS },
    idPrefix: nonEmpty,
    cursor: nonEmpty,
    limit: { type: "integer", minimum: 1, maximum: GRAPH_READ_MAX_REQUEST_LIMIT },
    asOf: { type: "string", minLength: 1 },
  },
} as const;

const closed = { type: "object", additionalProperties: false } as const;
const support = {
  ...closed,
  required: ["kind", "value"],
  properties: {
    kind: { type: "string", enum: ["support"] },
    value: {
      ...closed,
      required: ["id", "fact", "validFrom"],
      properties: { id: nonEmpty, fact: jsonValueRef(payloadDepth), validFrom: nonEmpty },
    },
  },
} as const;
const revoke = {
  ...closed,
  required: ["kind", "value"],
  properties: {
    kind: { type: "string", enum: ["revoke"] },
    value: { ...closed, required: ["id", "revokedAt"], properties: { id: nonEmpty, revokedAt: nonEmpty } },
  },
} as const;
const definitions = jsonValueDefinitions(payloadDepth);
function applySchema(items: typeof support | typeof revoke | { anyOf: readonly [typeof support, typeof revoke] }) {
  return {
    ...closed,
    required: ["requestId", "changes"],
    properties: { requestId: nonEmpty, changes: { type: "array", items } },
  } as const;
}
const supportOnly = { ...applySchema(support), definitions };
const revokeOnly = applySchema(revoke);
const both = { ...applySchema({ anyOf: [support, revoke] }), definitions };

export function makeApplySchema(allowedKinds: readonly string[] = ["support", "revoke"]) {
  if (!allowedKinds.length || allowedKinds.some((kind) => kind !== "support" && kind !== "revoke"))
    throw new Error("Invalid allowedKinds");
  if (allowedKinds.includes("support")) return allowedKinds.includes("revoke") ? both : supportOnly;
  return revokeOnly;
}

export const nodesSchema = {
  type: "object",
  additionalProperties: false,
  required: ["ids"],
  properties: {
    ids: {
      type: "array",
      items: nonEmpty,
      maxItems: GRAPH_READ_MAX_IDS,
    },
  },
} as const;

export const eventsTraceSchema = {
  type: "object",
  additionalProperties: false,
  required: ["eventId"],
  properties: { eventId: { type: "string", minLength: 1, maxLength: EVENT_TRACE_ID_LIMIT } },
} as const;

export const evidenceBatchSchema = {
  ...closed,
  required: ["writes"],
  definitions: jsonValueDefinitions(payloadDepth),
  properties: {
    writes: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      items: {
        ...closed,
        required: ["operation", "input"],
        properties: {
          operation: { type: "string", pattern: "^[a-z][a-z0-9-]*\\.(create|upsert|update|relation\\.link)$" },
          label: { type: "string", pattern: "^[a-zA-Z][a-zA-Z0-9_-]{0,63}$" },
          input: jsonValueRef(payloadDepth),
        },
      },
    },
  },
} as const;

const writeHeaderSchema = {
  key: { type: "string", minLength: 1, maxLength: GRAPH_WRITE_LIMITS.key, pattern: GRAPH_WRITE_PATTERNS.key.source },
  dryRun: { type: "boolean" },
} as const;

const groundedCreateSchema = {
  ...closed,
  description: "Create one grounded entity. Omit input.identifier to allocate a code for types with an idPrefix.",
  required: ["type", "input", "grounding"],
  properties: {
    type: { type: "string", pattern: GRAPH_WRITE_PATTERNS.type.source },
    input: jsonDictionary(jsonValueRef(payloadDepth - 1)),
    field: { ...nonEmpty, description: "Groundable text field; inferred when only one is populated." },
    language: { ...nonEmpty, description: "BCP 47 language tag; defaults to und (undetermined)." },
    grounding: {
      anyOf: [
        {
          ...closed,
          required: ["kind", "text", "author", "context"],
          properties: {
            kind: { type: "string", enum: ["quote"] },
            text: nonEmpty,
            author: nonEmpty,
            context: nonEmpty,
          },
        },
        {
          ...closed,
          required: ["kind", "id"],
          properties: { kind: { type: "string", enum: ["quote-ref"] }, id: nonEmpty },
        },
        {
          ...closed,
          description: "Verified file or document excerpt. The id references the existing source node.",
          required: ["kind", "id", "source", "path", "commitSha", "lineStart", "lineEnd", "digest"],
          properties: {
            kind: { type: "string", enum: ["citation"] },
            id: nonEmpty,
            source: nonEmpty,
            path: nonEmpty,
            commitSha: nonEmpty,
            lineStart: { type: "integer", minimum: 1 },
            lineEnd: { type: "integer", minimum: 1 },
            digest: { type: "string", pattern: GRAPH_WRITE_PATTERNS.digest.source },
          },
        },
      ],
    },
  },
} as const;

const writeBatchSchema = {
  type: "array",
  minItems: 1,
  maxItems: GRAPH_WRITE_LIMITS.writes,
  items: {
    ...closed,
    required: ["type", "action", "input"],
    properties: {
      type: { type: "string", pattern: GRAPH_WRITE_PATTERNS.type.source },
      action: { type: "string", enum: GRAPH_WRITE_ACTIONS },
      label: { type: "string", pattern: GRAPH_WRITE_PATTERNS.label.source },
      fragments: {
        type: "array",
        maxItems: GRAPH_WRITE_LIMITS.fragments,
        items: {
          ...closed,
          required: ["field", "id", "digest"],
          properties: {
            field: nonEmpty,
            id: nonEmpty,
            digest: { type: "string", pattern: GRAPH_WRITE_PATTERNS.digest.source },
          },
        },
      },
      binding: {
        ...closed,
        required: ["target", "field", "id"],
        properties: { target: nonEmpty, field: nonEmpty, id: nonEmpty },
      },
      input: jsonValueRef(payloadDepth),
    },
  },
} as const;

export const writeSchema = {
  definitions: jsonValueDefinitions(payloadDepth),
  anyOf: [
    { ...closed, required: ["key", "writes"], properties: { ...writeHeaderSchema, writes: writeBatchSchema } },
    { ...closed, required: ["key", "create"], properties: { ...writeHeaderSchema, create: groundedCreateSchema } },
  ],
} as const;

export const typesSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    type: nonEmpty,
    types: { type: "array", minItems: 1, items: nonEmpty },
    query: nonEmpty,
  },
} as const;

export const operationSchemas = [
  typesSchema,
  eventsTraceSchema,
  eventsListSchema,
  eventsCatalogSchema,
  countsSchema,
  nodesSchema,
  readSchema,
  evidenceBatchSchema,
  writeSchema,
  supportOnly,
  revokeOnly,
  both,
] as const;
