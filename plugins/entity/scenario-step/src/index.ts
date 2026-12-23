import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityScenarioStep, create: createEntityScenarioStep } = defineEntity(schema);
