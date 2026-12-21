import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityMilestone, create: createEntityMilestone } = defineEntity({ ...schema, deletable: true });
