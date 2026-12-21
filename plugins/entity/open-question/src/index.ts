import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityOpenQuestion, create: createEntityOpenQuestion } = defineEntity({
  ...schema,
  deletable: true,
});
