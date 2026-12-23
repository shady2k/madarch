import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export { createPersonUi, personUi } from "./ui.ts";
export const { token: entityPerson, create: createEntityPerson, kind: personKind } = defineEntity(schema);
