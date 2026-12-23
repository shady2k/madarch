const nonBlank = { type: "string", pattern: "\\S" } as const;
const nonBlankList = { type: "array", items: nonBlank } as const;
const positiveInt = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;

const budget = {
  type: "object",
  additionalProperties: false,
  properties: {
    maxTurns: positiveInt,
    maxTokens: positiveInt,
    timeoutMs: positiveInt,
  },
} as const;

const sourceBase = {
  revision: nonBlank,
  include: nonBlankList,
  exclude: nonBlankList,
} as const;

const sourceWithPath = {
  type: "object",
  additionalProperties: false,
  required: ["path"],
  properties: {
    kind: { anyOf: [{ type: "string", enum: ["git-repo", "directory"] }, { type: "null" }] },
    path: nonBlank,
    commitSha: nonBlank,
    repository: nonBlank,
    ...sourceBase,
  },
} as const;

const sourceWithRoot = {
  type: "object",
  additionalProperties: false,
  properties: {
    kind: { anyOf: [{ type: "string", enum: ["git-repo"] }, { type: "null" }] },
    ...sourceBase,
  },
} as const;

const runCommon = {
  producers: nonBlankList,
  kinds: nonBlankList,
  mode: { type: "string", enum: ["deterministic", "agent"] },
  budget,
  requestId: nonBlank,
  validFrom: nonBlank,
  verifiedAt: nonBlank,
} as const;

export const emptySchema = {
  type: "object",
  additionalProperties: false,
} as const;

export const planSchema = {
  type: "object",
  additionalProperties: false,
  properties: { producers: nonBlankList },
} as const;

export const runSchema = {
  type: "object",
  additionalProperties: false,
  required: ["source"],
  properties: { source: sourceWithPath, ...runCommon },
} as const;

export const runRootSchema = {
  type: "object",
  additionalProperties: false,
  required: ["source"],
  properties: { source: sourceWithRoot, ...runCommon },
} as const;

export const operationSchemas = [emptySchema, planSchema, runSchema, runRootSchema] as const;
