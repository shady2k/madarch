import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityPerson, create: createEntityPerson } = defineEntity(schema);
