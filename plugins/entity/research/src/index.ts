import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityResearch, create: createEntityResearch } = defineEntity(schema);
