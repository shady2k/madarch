import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const { token: entityReviewFinding, create: createEntityReviewFinding } = defineEntity(schema);
