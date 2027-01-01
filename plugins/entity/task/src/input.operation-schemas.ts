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
  entityIdInput,
  text,
} from "@madarch/entity-runtime";
import { TASK_STATUSES, TASK_PRIORITIES, TASK_TYPE_RULE } from "./spec.ts";
import { RELATION_RULES } from "./store.ts";
const fields = {
  ...entityProperties,
  identifier: text,
  status: choices(TASK_STATUSES),
  priority: choices(TASK_PRIORITIES),
  assignee: nonBlank,
  tracker: nonBlank,
  externalKey: nonBlank,
};
export { emptyInput as emptySchema, idInput as idSchema, searchInput as searchSchema };
export const createSchema = createInput({ ...fields, causeId: entityIdInput }, ["title", "causeId"]);
export const updateSchema = updateInput(fields);
export const listTasksSchema = closedListSchema({
  ...pageInput,
  status: fields.status,
  priority: fields.priority,
  assignee: nonBlank,
  tracker: nonBlank,
  externalKey: nonBlank,
  identifier: nonBlank,
  tag: nonBlank,
  relatedTo: entityIdInput,
  partOf: entityIdInput,
  milestone: entityIdInput,
  relationType: choices(RELATION_RULES.out),
});

export const operationSchemas = [
  ...Object.values(relationInputs(TASK_TYPE_RULE)),
  emptyInput,
  idInput,
  searchInput,
  createSchema,
  updateSchema,
  listTasksSchema,
] as const;
