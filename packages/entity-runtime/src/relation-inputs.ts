import {
  choices,
  closed,
  entityIdInput,
  evidenceWithOptionalVerification,
  nonBlank,
  provenanceInput,
  text,
} from "./input-schema.ts";
import { batchInput } from "./batch.ts";
import type { RelationRule } from "./relations.ts";
export const directions = ["out", "in", "both"] as const;
export const relationTypes = ({ relations: r, keyEdge }: RelationRule) => [
  ...new Set([...r.out, ...r.in, ...(keyEdge ? [keyEdge.relationType] : []), ...(r.keyOnly ?? [])]),
];
export function relationInputs(rule: RelationRule & { readonly stampsRelationEvidence?: true }) {
  const allowed = relationTypes(rule);
  const relationType = allowed.length ? choices(allowed) : { ...text, pattern: "(?!)" };
  const write = { requestId: nonBlank, relationType, fromId: entityIdInput, toId: entityIdInput };
  const link = closed(
    {
      ...write,
      note: text,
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
