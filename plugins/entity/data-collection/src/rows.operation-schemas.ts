import { viewSpecDefinitions, viewSpecSchema } from "@madarch/contract-object";
import { closed, nonBlank, text } from "@madarch/entity-runtime";

export const rowsInput = {
  ...closed(
    { id: nonBlank, search: text, offset: { type: "integer" }, limit: { type: "integer" }, settings: viewSpecSchema },
    ["id"],
  ),
  definitions: viewSpecDefinitions,
} as const;
export const operationSchemas = [rowsInput] as const;
