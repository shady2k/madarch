import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityDirectory, create: createEntityDirectory, kind: directoryKind } = defineEntity(schema);
