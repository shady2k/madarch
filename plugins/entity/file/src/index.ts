import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityFile, create: createEntityFile, kind: fileKind } = defineEntity(schema);
export const containsRelation = "contains" satisfies (typeof schema.relations.out)[number];
export const importsRelation = "imports" satisfies (typeof schema.relations.out)[number];
export { createFileUi, fileUi } from "./ui.ts";
