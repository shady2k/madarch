import { defineEntity } from "@madarch/entity-runtime";
import { readers } from "./readers.ts";
import { schema } from "./schema.ts";

export const { token: entityTable, create: createEntityTable, kind: tableKind } = defineEntity(schema, { readers });
export const writesTableRelation = "code.writes-table" satisfies (typeof schema.relations.in)[number];
