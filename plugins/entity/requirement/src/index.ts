import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityRequirement, create: createEntityRequirement } = defineEntity({
  ...schema,
  universalWrites: ["create", "update", "relation.link"],
});
