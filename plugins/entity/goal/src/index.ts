import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityGoal, create: createEntityGoal } = defineEntity(schema);
