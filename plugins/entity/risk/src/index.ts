import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityRisk, create: createEntityRisk } = defineEntity(schema);
