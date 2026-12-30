import { defineEntity } from "@madarch/entity-runtime";
import { readers } from "./readers.ts";
import { schema } from "./schema.ts";

export const { token: entityTable, create: createEntityTable, kind: tableKind } = defineEntity(schema, { readers });
export const writesTableRelation = "code.writes-table" satisfies (typeof schema.relations.in)[number];
export const referencesTableRelation = "code.references-table" satisfies (typeof schema.relations.out)[number];
export const tableFieldKeys = Object.freeze({
  name: "name",
  columns: "columns",
  indexes: "indexes",
  erDiagram: "erDiagram",
  schema: "schema",
  constraint: "constraint",
} as const satisfies Readonly<Record<string, keyof typeof schema.fields>>);
