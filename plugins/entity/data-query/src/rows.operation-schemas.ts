import { viewSpecDefinitions, viewSpecSchema } from "@madarch/contract-object";
import { closed, nonBlank, relationScopeInput, text } from "@madarch/entity-runtime";

export const rowsInput = {
  ...closed(
    {
      id: nonBlank,
      search: text,
      offset: { type: "integer" },
      limit: { type: "integer" },
      settings: viewSpecSchema,
      relationScope: relationScopeInput,
      contextRef: closed({ entityKind: nonBlank, id: nonBlank }, ["entityKind", "id"]),
    },
    ["id"],
  ),
  definitions: viewSpecDefinitions,
} as const;
export const operationSchemas = [rowsInput] as const;
