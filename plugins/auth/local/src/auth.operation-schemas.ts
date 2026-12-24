const nonBlank256 = { type: "string", minLength: 1, maxLength: 256, pattern: "^[^\\0]*\\S[^\\0]*$" } as const;
const typeEntry = { type: "string", minLength: 1, maxLength: 256, pattern: "^[^\\0*]*\\S[^\\0*]*$" } as const;
const action = { type: "string", enum: ["read", "create", "update", "delete"] } as const;

const delegationFields = {
  name: nonBlank256,
  actions: { type: "array", items: action, minItems: 1, maxItems: 4 },
  types: { type: "array", items: typeEntry, minItems: 1, maxItems: 256 },
  expiresAt: nonBlank256,
} as const;

export const emptySchema = {
  type: "object",
  additionalProperties: false,
} as const;

export const issueSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name", "actions", "types"],
  properties: delegationFields,
} as const;

export const revokeSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: nonBlank256 },
} as const;

export const approveSchema = {
  type: "object",
  additionalProperties: false,
  required: ["code", "name", "actions", "types"],
  properties: { code: nonBlank256, ...delegationFields },
} as const;

export const rejectSchema = {
  type: "object",
  additionalProperties: false,
  required: ["code"],
  properties: { code: nonBlank256 },
} as const;

export const operationSchemas = [emptySchema, issueSchema, revokeSchema, approveSchema, rejectSchema] as const;
