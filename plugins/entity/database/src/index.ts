import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityDatabase, create: createEntityDatabase, kind: databaseKind } = defineEntity(schema);
export const databaseContainsRelation = "contains" satisfies (typeof schema.relations.out)[number];
export const databaseFieldKeys = Object.freeze({
  name: "name",
  erDiagram: "erDiagram",
} as const satisfies Readonly<Record<string, keyof typeof schema.fields>>);
