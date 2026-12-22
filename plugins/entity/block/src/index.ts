import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityBlock, create: createEntityBlock } = defineEntity(schema);
