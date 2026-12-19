import { defineEntity } from "@madarch/entity-runtime";
import { readers } from "./readers.ts";
import { schema } from "./schema.ts";

export const { token: entityTable, create: createEntityTable } = defineEntity(schema, { readers });
