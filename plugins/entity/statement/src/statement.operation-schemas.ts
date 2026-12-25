import { availability } from "./schema.ts";

const text = { type: "string", pattern: "\\S" } as const;
const flag = { type: "boolean" } as const;
const pageFields = {
  page: text,
  section: text,
  language: text,
  acceptance: text,
  freshness: text,
  includeStale: flag,
} as const;

export const orphansInput = {
  type: "object",
  additionalProperties: false,
  properties: pageFields,
} as const;

export const pageInput = {
  ...orphansInput,
  properties: { ...pageFields, includeRelations: flag },
  required: ["page"],
} as const;

export const dependentsInput = {
  type: "object",
  additionalProperties: false,
  properties: { sourceId: text, includeRelations: flag },
  required: ["sourceId"],
} as const;

export const invalidateInput = {
  type: "object",
  additionalProperties: false,
  properties: {
    sourceId: text,
    requestId: text,
    commitSha: text,
    digest: text,
    availability: { type: "string", enum: availability.values },
    reason: text,
  },
  required: ["sourceId", "requestId"],
} as const;

const recheckOutcome = { type: "string", enum: ["unchanged", "changed", "missing", "unavailable"] } as const;
const recheckCheck = {
  type: "object",
  additionalProperties: false,
  required: ["outcome"],
  properties: {
    edgeId: text,
    statementId: text,
    outcome: recheckOutcome,
    digest: { anyOf: [text, { type: "null" }] },
    reason: text,
  },
} as const;

export const recheckSourceInput = {
  type: "object",
  additionalProperties: false,
  properties: {
    sourceId: text,
    requestId: text,
    commitSha: text,
    reason: text,
    checks: { type: "array", items: recheckCheck, minItems: 1 },
  },
  required: ["sourceId", "requestId", "checks"],
} as const;

export const operationSchemas = [
  pageInput,
  orphansInput,
  dependentsInput,
  invalidateInput,
  recheckSourceInput,
] as const;
