import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const {
  token: entityDocument,
  create: createEntityDocument,
  kind: documentKind,
} = defineEntity({ ...schema, deletable: true });
