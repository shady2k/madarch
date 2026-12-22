import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityCiJob, create: createEntityCiJob } = defineEntity(schema);
