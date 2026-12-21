import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entitySymbol, create: createEntitySymbol, kind: symbolKind } = defineEntity(schema);
