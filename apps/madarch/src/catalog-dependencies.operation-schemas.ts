export const catalogDependenciesInput = {
  type: "object",
  properties: {
    scope: { type: "string", maxLength: 120 },
    expandedGroups: {
      type: "array",
      items: { type: "string", maxLength: 120 },
      maxItems: 100,
    },
    locale: { type: "string", enum: ["ru", "en"] },
    visiblePrefixes: {
      type: "array",
      items: { type: "string", maxLength: 120 },
      maxItems: 500,
    },
  },
  additionalProperties: false,
} as const;

export const operationSchemas = [catalogDependenciesInput];
