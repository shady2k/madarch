import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityProduct, create: createEntityProduct } = defineEntity(schema);
