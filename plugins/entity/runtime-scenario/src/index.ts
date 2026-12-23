import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityRuntimeScenario, create: createEntityRuntimeScenario } = defineEntity(schema);
