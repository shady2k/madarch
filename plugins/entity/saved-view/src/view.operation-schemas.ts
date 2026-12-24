import { viewSpecDefinitions, viewSpecSchema } from "@madarch/contract-object";
import { closed, expectedVersion, nonBlank, text } from "@madarch/entity-runtime";

const source = closed({ entityKind: nonBlank, id: nonBlank }, ["entityKind", "id"]);
export const listInput = closed({ source }, ["source"]);
export const saveInput = {
  ...closed(
    {
      source,
      title: nonBlank,
      settings: viewSpecSchema,
      id: text,
      key: text,
      requestId: text,
      expectedVersion,
      isDefault: { type: "boolean" },
    },
    ["source", "title", "settings"],
  ),
  definitions: viewSpecDefinitions,
} as const;
export const operationSchemas = [listInput, saveInput] as const;
