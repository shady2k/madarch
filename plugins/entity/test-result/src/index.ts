import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityTestResult, create: createEntityTestResult } = defineEntity(schema);
