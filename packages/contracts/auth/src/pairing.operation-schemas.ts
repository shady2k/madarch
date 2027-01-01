const code = { type: "string", pattern: "^[A-Z]{4}-[0-9]{4}$" } as const;
const action = { type: "string", enum: ["read", "create", "update", "delete"] } as const;
const requestedSummary = {
  name: { type: "string", minLength: 1, maxLength: 256, pattern: "^[^\\0]*\\S[^\\0]*$" },
  actions: { type: "array", items: action, minItems: 1, maxItems: 4 },
  types: {
    type: "array",
    items: { type: "string", minLength: 1, maxLength: 256, pattern: "^[^\\0*]*\\S[^\\0*]*$" },
    minItems: 1,
    maxItems: 256,
  },
} as const;
export const requestedSchema = {
  type: "object",
  additionalProperties: false,
  required: ["code", "adapter", "expiresAt"],
  properties: {
    code,
    adapter: { type: "string", enum: ["cli", "mcp"] },
    expiresAt: { type: "string" },
    ...requestedSummary,
  },
} as const;
export const resolvedSchema = {
  type: "object",
  additionalProperties: false,
  required: ["code", "decision"],
  properties: { code, decision: { type: "string", enum: ["approved", "rejected"] } },
} as const;
export const tokensSchema = { type: "object", additionalProperties: false, properties: {}, required: [] } as const;

export const operationSchemas = [requestedSchema, resolvedSchema, tokensSchema];
