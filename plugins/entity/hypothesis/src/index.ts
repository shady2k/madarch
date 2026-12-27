import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityHypothesis, create: createEntityHypothesis } = defineEntity(schema);
