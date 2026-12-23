import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityCrosscuttingConcept, create: createEntityCrosscuttingConcept } = defineEntity(schema);
