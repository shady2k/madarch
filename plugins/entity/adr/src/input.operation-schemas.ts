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
import { ADR_STATUSES, ADR_TYPE_RULE } from "./spec.ts";
const fields = {
  ...entityProperties,
  status: choices(ADR_STATUSES),
  context: nonBlank,
  decision: nonBlank,
  consequences: text,
  date: nonBlank,
  identifier: text,
  outcome: text,
  decision_reason: text,
  decided_at: nonBlank,
};
export { emptyInput as emptySchema, idInput as idSchema, searchInput as searchSchema };
export const createSchema = createInput(fields, ["title", "context", "decision"]);
export const updateSchema = updateInput(fields);
export const listAdrsSchema = closedListSchema({
  ...pageInput,
  status: fields.status,
  identifier: nonBlank,
  tag: nonBlank,
});
export const upsertSchema = createInput(fields, []);
export const operationSchemas = [
  ...Object.values(relationInputs(ADR_TYPE_RULE)),
  emptyInput,
  idInput,
  searchInput,
  createSchema,
  updateSchema,
  listAdrsSchema,
  upsertSchema,
] as const;
