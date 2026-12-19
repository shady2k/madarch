import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityModule, create: createEntityModule } = defineEntity(schema);
