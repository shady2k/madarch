import { closedListSchema, relationInputs } from "@madarch/entity-runtime";
import {
  choices,
  closed,
  createInput,
  emptyInput,
  entityProperties,
  idInput,
  nonBlank,
  pageInput,
  searchInput,
  updateInput,
  entityIdInput,
  evidenceInput,
  text,
} from "@madarch/entity-runtime";
import { COMPONENT_KINDS, COMPONENT_STATUSES, COMPONENT_TYPE_RULE } from "./spec.ts";
const fields = {
  ...entityProperties,
  componentKind: choices(COMPONENT_KINDS),
  status: choices(COMPONENT_STATUSES),
  description: text,
  contracts: { type: "array", items: nonBlank } as const,
};
export { emptyInput as emptySchema, idInput as idSchema, searchInput as searchSchema };
export const createSchema = createInput(
  { ...fields, ownerId: entityIdInput, name: nonBlank, ownerEvidence: evidenceInput },
  ["title", "componentKind", "ownerId"],
);
export const updateSchema = updateInput(fields);
export const listComponentsSchema = closedListSchema({
  ...pageInput,
  componentKind: fields.componentKind,
  status: fields.status,
  tag: nonBlank,
});
export const keySchema = closed({ name: nonBlank, ownerId: entityIdInput }, ["name", "ownerId"]);
export const operationSchemas = [
  ...Object.values(relationInputs(COMPONENT_TYPE_RULE)),
  emptyInput,
  idInput,
  searchInput,
  createSchema,
  updateSchema,
  listComponentsSchema,
  keySchema,
] as const;
