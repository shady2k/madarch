import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityTransition, create: createEntityTransition } = defineEntity(schema);
