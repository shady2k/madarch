import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityFile, create: createEntityFile, kind: fileKind } = defineEntity(schema);
