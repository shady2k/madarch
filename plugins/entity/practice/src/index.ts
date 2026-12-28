import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityPractice, create: createEntityPractice } = defineEntity(schema);
