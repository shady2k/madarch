import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityAcceptanceCriterion, create: createEntityAcceptanceCriterion } = defineEntity(schema);
