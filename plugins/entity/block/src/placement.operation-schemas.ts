import {
  choices,
  closed,
  entityIdInput,
  expectedVersion,
  nonBlank,
  provenanceInput,
  text,
} from "@madarch/entity-runtime";
const common = {
  requestId: nonBlank,
  fromId: entityIdInput,
  toId: entityIdInput,
  relationType: choices(["has-block", "has-statement"]),
};
const required = Object.keys(common);
const placement = {
  anyOf: [
    closed({ at: choices(["first", "last"]) }, ["at"]),
    closed({ at: choices(["before", "after"]), edgeId: entityIdInput }, ["at", "edgeId"]),
  ],
} as const;
export const placementInputs = {
  link: closed({ ...common, placement, note: text, ...provenanceInput }, required),
  move: closed({ ...common, placement, expectedVersion }, [...required, "placement", "expectedVersion"]),
  unlink: closed(common, required),
};
export const operationSchemas = Object.values(placementInputs);
