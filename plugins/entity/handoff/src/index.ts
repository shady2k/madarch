import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityHandoff, create: createEntityHandoff } = defineEntity(schema);
