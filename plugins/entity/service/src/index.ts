import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityService, create: createEntityService } = defineEntity({ ...schema, deletable: true });
