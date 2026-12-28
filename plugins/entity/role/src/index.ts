import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityRole, create: createEntityRole } = defineEntity(schema);
