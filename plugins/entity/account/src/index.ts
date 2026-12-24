import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export { accountUi, createAccountUi } from "./ui.ts";
export const { token: entityAccount, create: createEntityAccount, kind: accountKind } = defineEntity(schema);
