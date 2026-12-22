import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityTechnology, create: createEntityTechnology } = defineEntity(schema);
