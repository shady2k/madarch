import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityHost, create: createEntityHost } = defineEntity(schema);
