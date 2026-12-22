import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityApiOperation, create: createEntityApiOperation } = defineEntity(schema);
