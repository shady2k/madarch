import { jsonDictionary } from "@madarch/plugin-api";

const nonBlank = { type: "string", pattern: "\\S" } as const;

export const translationReadSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: {
    id: nonBlank,
    locale: nonBlank,
    lang: nonBlank,
  },
} as const;

const singleRunSchema = {
  type: "object",
  additionalProperties: false,
  required: ["entityType"],
  properties: {
    id: nonBlank,
    entityId: nonBlank,
    entityType: { type: "string", pattern: "^[a-z][a-z0-9-]*$" },
    kind: { type: "string" },
    version: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    revokedAt: { type: ["string", "null"] },
    deleted: { type: "boolean" },
  },
} as const;

export const translationRunSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...singleRunSchema.properties,
    batchRequestId: nonBlank,
  },
  oneOf: [{ required: ["entityType"] }, { required: ["batchRequestId"] }],
} as const;

const version = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;
const fieldSchema = {
  type: "object",
  additionalProperties: false,
  required: ["value", "sourceVersion", "sourceDigest", "status"],
  properties: {
    value: { type: "string" },
    sourceVersion: version,
    sourceDigest: { type: "string", pattern: "^[a-f0-9]{64}$", minLength: 64, maxLength: 64 },
    status: { type: "string", enum: ["fresh", "stale"] },
    sourceLang: nonBlank,
    lang: nonBlank,
  },
} as const;
export const translationWriteSchema = {
  ...translationReadSchema,
  required: ["id", "requestId", "expectedSourceVersion", "expectedOverlayRevision", "fields"],
  properties: {
    ...translationReadSchema.properties,
    requestId: nonBlank,
    expectedSourceVersion: version,
    expectedOverlayRevision: { ...version, minimum: 0 },
    fields: jsonDictionary(fieldSchema),
  },
} as const;

export const operationSchemas = [translationReadSchema, translationRunSchema, translationWriteSchema] as const;
