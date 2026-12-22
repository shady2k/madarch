import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityContract, create: createEntityContract } = defineEntity(schema);
