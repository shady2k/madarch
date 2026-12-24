const text = { type: "string" } as const;

export const defaultsInput = {
  type: "object",
  additionalProperties: false,
  properties: { space: text, requestId: text },
} as const;

export const operationSchemas = [defaultsInput] as const;
