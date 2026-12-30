import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityRepository, create: createEntityRepository, kind: repositoryKind } = defineEntity(schema);
export const repositoryContainsRelation = "code.contains" satisfies (typeof schema.relations.out)[number];
