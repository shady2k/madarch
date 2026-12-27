import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityOrganization, create: createEntityOrganization } = defineEntity(schema);
