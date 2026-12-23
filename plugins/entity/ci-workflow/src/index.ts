import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityCiWorkflow, create: createEntityCiWorkflow } = defineEntity(schema);
