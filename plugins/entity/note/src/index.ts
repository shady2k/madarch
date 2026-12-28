import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityNote, create: createEntityNote } = defineEntity(schema);
