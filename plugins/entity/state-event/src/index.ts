import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityStateEvent, create: createEntityStateEvent } = defineEntity(schema);
