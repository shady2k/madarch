import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const {
  token: entityGlossaryTerm,
  create: createEntityGlossaryTerm,
  kind: glossaryTermKind,
} = defineEntity({ ...schema, deletable: true });
