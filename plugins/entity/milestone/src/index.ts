import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export { createMilestoneUi, milestoneUi } from "./ui.ts";
export const { token: entityMilestone, create: createEntityMilestone } = defineEntity(schema);
