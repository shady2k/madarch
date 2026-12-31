import { closedListSchema, relationInputs } from "@madarch/entity-runtime";
import {
  choices,
  createInput,
  emptyInput,
  entityProperties,
  idInput,
  nonBlank,
  pageInput,
  searchInput,
  updateInput,
  text,
} from "@madarch/entity-runtime";
import { DIAGRAM_FORMATS, DIAGRAM_TYPE_RULE } from "./spec.ts";
const fields = { ...entityProperties, format: choices(DIAGRAM_FORMATS), content: nonBlank, description: text };
export { emptyInput as emptySchema, idInput as idSchema, searchInput as searchSchema };
export const createSchema = createInput(fields, ["title", "format", "content"]);
export const updateSchema = updateInput(fields);
export const listDiagramsSchema = closedListSchema({ ...pageInput, format: fields.format, tag: nonBlank });

export const operationSchemas = [
  ...Object.values(relationInputs(DIAGRAM_TYPE_RULE)),
  emptyInput,
  idInput,
  searchInput,
  createSchema,
  updateSchema,
  listDiagramsSchema,
] as const;
