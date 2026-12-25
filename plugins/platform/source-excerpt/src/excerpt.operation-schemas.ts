const positiveInt = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;

export const excerptSchema = {
  type: "object",
  additionalProperties: false,
  required: ["path", "commitSha", "statementId", "sourceId"],
  properties: {
    path: { type: "string", minLength: 1 },
    commitSha: { type: "string", pattern: "^[0-9a-fA-F]{7,40}$" },
    statementId: { type: "string" },
    sourceId: { type: "string" },
    lineStart: positiveInt,
    lineEnd: positiveInt,
    lines: { type: "array", items: positiveInt, minItems: 1, maxItems: 200 },
  },
} as const;

export const recheckSchema = {
  type: "object",
  additionalProperties: false,
  required: ["sourceId", "requestId"],
  properties: {
    sourceId: { type: "string", pattern: "\\S" },
    requestId: { type: "string", pattern: "\\S" },
    commitSha: { type: "string", pattern: "^[0-9a-fA-F]{7,40}$" },
    reason: { type: "string", pattern: "\\S" },
  },
} as const;

export const operationSchemas = [excerptSchema, recheckSchema] as const;
