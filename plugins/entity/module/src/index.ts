import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityModule, create: createEntityModule, kind: moduleKind } = defineEntity(schema);
export const moduleFolderRelation = "code.module-folder" satisfies (typeof schema.relations.out)[number];
