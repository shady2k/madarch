import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityDomain, create: createEntityDomain } = defineEntity(schema);
