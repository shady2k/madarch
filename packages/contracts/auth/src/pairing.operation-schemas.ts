const code = { type: "string", pattern: "^[A-Z]{4}-[0-9]{4}$" } as const;
export const requestedSchema = {
  type: "object",
  additionalProperties: false,
  required: ["code", "adapter", "expiresAt"],
  properties: { code, adapter: { type: "string", enum: ["cli", "mcp"] }, expiresAt: { type: "string" } },
} as const;
export const resolvedSchema = {
  type: "object",
  additionalProperties: false,
  required: ["code", "decision"],
  properties: { code, decision: { type: "string", enum: ["approved", "rejected"] } },
} as const;
export const tokensSchema = { type: "object", additionalProperties: false, properties: {}, required: [] } as const;

export const operationSchemas = [requestedSchema, resolvedSchema, tokensSchema];
