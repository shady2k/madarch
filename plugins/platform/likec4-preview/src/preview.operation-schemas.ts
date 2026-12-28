export const likec4PreviewInput = {
  type: "object",
  properties: { source: { type: "string", maxLength: 100000 } },
  required: ["source"],
  additionalProperties: false,
} as const;

export const operationSchemas = [likec4PreviewInput];
