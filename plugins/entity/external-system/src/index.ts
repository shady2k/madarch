import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityExternalSystem, create: createEntityExternalSystem } = defineEntity(schema);
