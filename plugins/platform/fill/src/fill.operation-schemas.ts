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
  required: ["revision"],
  properties: {
    kind: { anyOf: [{ type: "string", enum: ["git-repo"] }, { type: "null" }] },
    ...sourceBase,
  },
} as const;

const assignments = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "producerId"],
    properties: { kind: nonBlank, producerId: nonBlank },
  },
} as const;

const runCommon = {
  producers: nonBlankList,
  kinds: nonBlankList,
  assignments,
  budget,
  requestId: nonBlank,
  validFrom: nonBlank,
  verifiedAt: nonBlank,
} as const;

export const emptySchema = {
  type: "object",
  additionalProperties: false,
} as const;

export const statusSchema = { ...emptySchema, properties: { runId: nonBlank } } as const;

export const planSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    producers: nonBlankList,
    kinds: nonBlankList,
    assignments,
    source: {
      anyOf: [
        { type: "object", additionalProperties: false, properties: { id: nonBlank, ...sourceBase }, required: ["id"] },
        sourceWithPath,
        sourceWithRoot,
      ],
    },
  },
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

const connectedSource = { ...sourceWithRoot, required: ["id"], properties: { id: nonBlank, ...sourceBase } } as const;
export const runConnectedSchema = { ...runSchema, properties: { source: connectedSource, ...runCommon } } as const;
export const runConfiguredSchema = {
  ...runSchema,
  properties: { source: { anyOf: [connectedSource, sourceWithRoot] }, ...runCommon },
} as const;

const connectionText = { type: "string", minLength: 1, maxLength: 2048 } as const;
export const connectSchema = {
  ...emptySchema,
  properties: { type: connectionText, location: connectionText, name: connectionText, branch: connectionText },
  required: ["type", "location"],
} as const;
export const disconnectSchema = { ...emptySchema, properties: { id: connectionText }, required: ["id"] } as const;
const folderPath = { type: "string", minLength: 1, maxLength: 4096 } as const;
export const foldersSchema = { ...emptySchema, properties: { path: folderPath } } as const;

export const operationSchemas = [
  connectSchema,
  disconnectSchema,
  foldersSchema,
  emptySchema,
  planSchema,
  statusSchema,
  runSchema,
  runRootSchema,
  runConnectedSchema,
  runConfiguredSchema,
] as const;
