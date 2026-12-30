import { JSON_DICTIONARY_PATTERN } from "@madarch/plugin-api";
const nonBlank = { type: "string", pattern: "\\S" } as const;
const nonBlankList = { type: "array", items: nonBlank } as const;
const idPrefixesSchema = {
  type: "object",
  additionalProperties: false,
  patternProperties: {
    [JSON_DICTIONARY_PATTERN]: { type: "string", pattern: "^[A-Z][A-Z0-9]*$" },
  },
} as const;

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
    idPrefixes: idPrefixesSchema,
    plugins: nonBlankList,
  },
} as const;

export const openSchema = {
  type: "object",
  additionalProperties: false,
  required: ["workspaceId"],
  properties: { workspaceId: nonBlank },
} as const;

export const renameSchema = {
  type: "object",
  additionalProperties: false,
  required: ["workspaceId", "name"],
  properties: { workspaceId: nonBlank, name: nonBlank },
} as const;

export const deleteSchema = {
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
    idPrefixes: idPrefixesSchema,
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
  renameSchema,
  deleteSchema,
  updatePluginsSchema,
  updateSettingsSchema,
  updateNavigationSchema,
] as const;
