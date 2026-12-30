import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityPullRequest, create: createEntityPullRequest } = defineEntity(schema);
