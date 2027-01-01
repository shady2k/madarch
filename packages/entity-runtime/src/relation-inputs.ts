import {
  choices,
  closed,
  entityIdInput,
  integerInput,
  evidenceWithOptionalVerification,
  nonBlank,
  provenanceInput,
  text,
} from "./input-schema.ts";
import { batchInput } from "./batch.ts";
import { withGroundingRelation } from "./grounding.ts";
import type { RelationRule } from "./relations.ts";
export const directions = ["out", "in", "both"] as const;
export const relationTypes = (rule: RelationRule) => {
  const r = withGroundingRelation(rule);
  const { keyEdge } = rule;
  return [...new Set([...r.out, ...r.in, ...(keyEdge ? [keyEdge.relationType] : []), ...(r.keyOnly ?? [])])];
};
export function relationInputs(rule: RelationRule & { readonly stampsRelationEvidence?: true }) {
  const allowed = relationTypes(rule);
  const relationType = allowed.length ? choices(allowed) : { ...text, pattern: "(?!)" };
  const write = { requestId: nonBlank, relationType, fromId: entityIdInput, toId: entityIdInput };
  const link = closed(
    {
      ...write,
      note: text,
      ...(rule.relations.ordered?.length ? { order: integerInput(1, Number.MAX_SAFE_INTEGER) } : {}),
      ...provenanceInput,
      ...(rule.stampsRelationEvidence ? { evidence: evidenceWithOptionalVerification } : {}),
    },
    Object.keys(write),
  );
  return {
    list: closed({
      entityId: entityIdInput,
      relationType,
      direction: { ...choices(directions), type: ["string", "null"], enum: [...directions, null] },
      includeInactive: { type: ["boolean", "null"] },
    }),
    link,
    linkBatch: batchInput(link),
    unlink: closed(write, Object.keys(write)),
  };
}
