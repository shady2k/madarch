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

export const expectedApprovalInput = {
  type: "object",
  additionalProperties: false,
  required: ["sourceId", "sourceLocator", "sourceDigest", "statementVersion"],
  properties: {
    entityId: text,
    fragmentField: text,
    fragmentId: text,
    fragmentDigest: text,
    sourceId: text,
    sourceLocator: text,
    sourceDigest: text,
    statementVersion: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  },
} as const;

const plainText = { type: "string" } as const;
const nullableText = { type: ["string", "null"] } as const;
const intField = { type: "integer", minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER } as const;
const evidenceObj = {
  type: "object",
  additionalProperties: false,
  properties: {
    source: text,
    path: text,
    commitSha: text,
    digest: text,
    verifiedAt: text,
    lineStart: intField,
    lineEnd: intField,
  },
  required: ["source", "path", "commitSha", "digest", "verifiedAt", "lineStart", "lineEnd"],
} as const;
const patchFields = {
  evidence: { anyOf: [text, evidenceObj] },
  validFrom: text,
  verifiedAt: text,
  commitSha: text,
  producerId: text,
  fillMode: { type: "string", enum: ["deterministic", "agent"] },
  page: plainText,
  section: nullableText,
  fragmentField: nullableText,
  fragmentStepId: nullableText,
  fragmentId: nullableText,
  fragmentDigest: nullableText,
  fragmentRefs: nullableText,
  order: intField,
  text: plainText,
  language: plainText,
  author: plainText,
  authorKind: { type: "string", enum: ["agent", "person"] },
  availability: { type: "string", enum: availability.values },
  support: { type: "string", enum: ["supported", "unsupported", "unknown", "unverified", "orphan"] },
  acceptance: { type: "string", enum: ["proposed", "accepted", "rejected", "needs-review"] },
  freshness: { type: "string", enum: ["fresh", "stale"] },
  staleReason: nullableText,
} as const;

export const statementUpdateInput = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: text,
    requestId: text,
    expectedVersion: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    patch: { type: "object", additionalProperties: false, properties: patchFields, required: [] },
    expectedApproval: expectedApprovalInput,
  },
  required: ["id", "requestId", "patch"],
} as const;

export const operationSchemas = [
  pageInput,
  orphansInput,
  dependentsInput,
  invalidateInput,
  recheckSourceInput,
  statementUpdateInput,
] as const;
