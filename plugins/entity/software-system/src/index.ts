import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entitySoftwareSystem, create: createEntitySoftwareSystem } = defineEntity(schema);
