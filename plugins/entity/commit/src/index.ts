import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityCommit, create: createEntityCommit, kind: commitKind } = defineEntity(schema);
