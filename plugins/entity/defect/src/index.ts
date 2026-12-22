import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityDefect, create: createEntityDefect } = defineEntity(schema);
