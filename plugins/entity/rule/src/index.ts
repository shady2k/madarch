import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityRule, create: createEntityRule } = defineEntity({ ...schema, deletable: true });
