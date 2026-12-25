import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityRuleCheck, create: createEntityRuleCheck } = defineEntity(schema);
