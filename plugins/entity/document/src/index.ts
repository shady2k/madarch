import { defineEntity } from "@madarch/entity-runtime";
import { schema } from "./schema.ts";

export const {
  token: entityDocument,
  create: createEntityDocument,
  kind: documentKind,
} = defineEntity({ ...schema, deletable: true });
export const documentKinds = schema.fields.kind.values;
export const documentKindRules = Object.freeze({
  kinds: schema.fields.kind.values,
  defaultKind: "note" as (typeof schema.fields.kind.values)[number],
  patterns: Object.freeze([
    Object.freeze({ kind: "overview" as const, pattern: /(readme|overview|index)\.(md|mdx)$/ }),
    Object.freeze({ kind: "runbook" as const, pattern: /(runbook|ops|incident)/ }),
    Object.freeze({ kind: "guide" as const, pattern: /(guide|docs\/|contributing)/ }),
  ]),
});
export const documentsRelation = "documents" satisfies (typeof schema.relations.out)[number];
export const describesRelation = "describes" satisfies (typeof schema.relations.out)[number];
