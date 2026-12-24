import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityDatabase, create: createEntityDatabase, kind: databaseKind } = defineEntity(schema);
export const databaseContainsRelation = "contains" satisfies (typeof schema.relations.out)[number];
