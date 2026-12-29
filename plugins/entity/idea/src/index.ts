import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityIdea, create: createEntityIdea } = defineEntity(schema);
