import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityUserStory, create: createEntityUserStory } = defineEntity(schema);
