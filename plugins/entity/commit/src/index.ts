import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityCommit, create: createEntityCommit, kind: commitKind } = defineEntity(schema);
export const authoredByRelation = "authoredBy" satisfies (typeof schema.relations.out)[number];
export const commitRelation = "commit" satisfies (typeof schema.relations.out)[number];
