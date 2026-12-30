import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityUserJourney, create: createEntityUserJourney } = defineEntity({
  ...schema,
  deletable: true,
});
