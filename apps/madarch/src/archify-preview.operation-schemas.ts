export const archifyPreviewInput = {
  type: "object",
  properties: { source: { type: "string", maxLength: 100000 } },
  required: ["source"],
  additionalProperties: false,
} as const;

export const operationSchemas = [archifyPreviewInput];
