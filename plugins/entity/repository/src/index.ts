import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityRepository, create: createEntityRepository, kind: repositoryKind } = defineEntity(schema);
