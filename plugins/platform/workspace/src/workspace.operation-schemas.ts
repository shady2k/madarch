const nonBlank = { type: "string", pattern: "\\S" } as const;
const nonBlankList = { type: "array", items: nonBlank } as const;

export const emptySchema = {
  type: "object",
  additionalProperties: false,
} as const;

export const createSchema = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: {
    name: nonBlank,
    id: { type: "string" },
    template: { type: "string" },
    contentLanguage: { type: "string" },
    translationLanguages: nonBlankList,
    timeZone: { type: "string" },
    plugins: nonBlankList,
  },
} as const;

export const openSchema = {
  type: "object",
  additionalProperties: false,
  required: ["workspaceId"],
  properties: { workspaceId: nonBlank },
} as const;

export const updatePluginsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    enable: nonBlankList,
    disable: nonBlankList,
    template: { type: "string" },
  },
} as const;

export const updateSettingsSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    contentLanguage: { type: "string" },
    translationLanguages: nonBlankList,
    timeZone: { type: "string" },
  },
} as const;

const trimmedKey = { type: "string", minLength: 1, pattern: "^\\S([\\s\\S]*\\S)?$" } as const;
const navigationViewSchema = {
  type: "object",
  additionalProperties: false,
  required: ["operation", "view"],
  properties: { operation: trimmedKey, view: trimmedKey },
} as const;

export const updateNavigationSchema = {
  type: "object",
  additionalProperties: false,
  required: ["pages", "views"],
  properties: {
    pages: { type: "array", items: trimmedKey },
    views: { type: "array", items: navigationViewSchema },
  },
} as const;

export const operationSchemas = [
  emptySchema,
  createSchema,
  openSchema,
  updatePluginsSchema,
  updateSettingsSchema,
  updateNavigationSchema,
] as const;
