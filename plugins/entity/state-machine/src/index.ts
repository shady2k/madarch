import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityStateMachine, create: createEntityStateMachine } = defineEntity(schema);
