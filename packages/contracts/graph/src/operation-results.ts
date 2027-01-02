import { z } from "zod";
import { graphGroundedWriteInput } from "./write-input.ts";
import { graphRow as jsonObject, graphValue as resultValue } from "./graph-values.ts";

const string = z.string();
const count = z.int().nonnegative();
const json = z.json();
const freshness = z.object({ verifiedAt: string.nullable(), commitSha: string.nullable() });
const page = { total: count, cursor: string.optional() };
const evidence = z.object({ path: string.optional(), lineStart: count.optional() }).catchall(resultValue.optional());
const node = z.object({ id: string, type: string, key: json, title: string });
const edge = z.object({
  id: string,
  fromId: string,
  toId: string,
  relationType: string,
  neighbor: node.pick({ type: true, title: true }).extend({ id: string.optional() }).optional(),
  note: string.optional(),
  evidence: evidence.optional(),
});
const typeEntry = z.object({
  type: string,
  title: string,
  entityKind: string.optional(),
  collection: jsonObject.optional(),
});
const relation = z.object({
  relation: string,
  direction: z.enum(["in", "out"]),
  targetTypes: string.array().optional(),
});
const prerequisite = z.object({
  relation: string,
  targetTypes: string.array(),
  minCount: count,
  requiredWhen: z.enum(["always", "fill", "lifecycle"]),
  requiredFor: string.array().optional(),
  direction: z.enum(["in", "out"]).optional(),
  parent: z.boolean().optional(),
  dependsOn: string.optional(),
});
const nativeActionInput = z.object({
  operation: string,
  required: string.array(),
  optional: string.array().optional(),
  relationField: string.optional(),
});
const actionInput = z.object({
  action: string,
  operation: string,
  contract: z.enum(["generic", "native"]).optional(),
  required: string.array(),
  optional: string.array().optional(),
  enums: z.record(string, string.array()).optional(),
  requiredRelations: z
    .record(
      string,
      z.object({
        count,
        targetTypes: string.array(),
        dependsOn: string.optional(),
      }),
    )
    .optional(),
  relationField: string.optional(),
  native: nativeActionInput.optional(),
});
const groundingInfo = z.object({
  kinds: z.object({ kind: string, required: string.array() }).array(),
  fields: string.array().optional(),
  publication: z.object({ field: string.optional(), values: string.array() }).optional(),
  allowedReferenceTargets: z.record(string, string.array()).optional(),
});
const typeDetail = z.object({
  type: string,
  prerequisites: prerequisite.array(),
  relations: relation.array(),
});
const examplePlaceholder = z.object({
  path: string,
  kind: z.enum(["owner", "relation", "target"]),
  targetTypes: string.array(),
  count: count.optional(),
  dependsOn: string.optional(),
});
const batchExample = z.object({
  input: z.object({
    key: string,
    writes: z.object({ type: string, action: string, input: jsonObject }).array(),
  }),
  placeholders: examplePlaceholder.array().optional(),
});
const nativeExample = z.object({
  operation: string,
  input: jsonObject,
  placeholders: examplePlaceholder.array().optional(),
});
const compactTypeDetail = typeDetail.extend({
  title: string,
  idPrefix: string.optional(),
  fields: z
    .object({
      name: string,
      type: string,
      required: z.boolean(),
      generatedOnCreate: z.literal(true).optional(),
      nullable: z.literal(true).optional(),
      values: string.array().optional(),
    })
    .array(),
  grounding: z
    .union([
      groundingInfo,
      z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("structural") }),
        z.object({ kind: z.literal("text"), fields: string.array() }),
      ]),
    ])
    .optional(),
  writeExample: graphGroundedWriteInput.optional(),
  batchExample: batchExample.optional(),
  nativeExample: nativeExample.optional(),
  examples: z.object({ cli: string }).optional(),
  actions: actionInput.array().optional(),
});
const typeUnavailable = z.object({
  status: z.literal("unavailable"),
});
const types = z.union([
  z.object({ types: typeEntry.array(), next: string.optional() }),
  compactTypeDetail,
  typeDetail.extend({ schema: jsonObject }),
  typeUnavailable,
  z.object({
    results: z
      .union([compactTypeDetail, typeDetail.extend({ schema: jsonObject }), typeUnavailable.extend({ type: string })])
      .array(),
    next: string.optional(),
  }),
]);
const search = z.union([
  z.object({
    ...page,
    items: node.extend({ snippet: string.optional(), query: string.optional() }).array(),
    count,
    coverage: z.enum(["partial", "complete"]),
    freshness,
  }),
  z.object({ total: count, items: jsonObject.array(), count: z.never().optional(), coverage: z.never().optional() }),
]);
const show = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unknown"), freshness }),
  node.extend({
    status: z.literal("found"),
    freshness,
    fields: jsonObject.optional(),
    fieldsTruncated: z.boolean().optional(),
    edges: edge.array().optional(),
    edgesTotal: count.optional(),
    edgesHasMore: z.boolean().optional(),
    backlinks: edge.array().optional(),
    backlinksTotal: count.optional(),
    backlinksHasMore: z.boolean().optional(),
    evidence: evidence.optional(),
    traversal: z.object({ total: count, hasMore: z.boolean(), nodes: node.array(), edges: edge.array() }).optional(),
  }),
]);
const batch = z.object({
  items: z
    .discriminatedUnion("status", [
      z.object({
        id: string,
        status: z.literal("found"),
        node: node.extend({ key: resultValue, fields: jsonObject.optional() }),
      }),
      z.object({ id: string, status: z.literal("unknown"), node: z.null() }),
      z.object({ status: z.literal("too_large"), node: z.null() }),
    ])
    .array(),
  processed: count,
  total: count,
  hasMore: z.boolean(),
  freshness,
});
const text = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unknown"), evidence: evidence.optional(), freshness }),
  z.object({
    status: z.literal("found"),
    freshness,
    id: string,
    field: string,
    lineStart: count,
    lineEnd: count.nullable(),
    totalLines: count,
    text: string,
    truncated: z.boolean(),
    evidence,
    fragments: z.object({ field: string, id: string, digest: string }).array().optional(),
    continuation: z.object({ lineStart: count, columnStart: count.optional() }).optional(),
  }),
]);
const neighbors = z.object({
  ...page,
  status: z.enum(["found", "unknown"]),
  items: edge.array(),
  hasMore: z.boolean(),
  freshness,
});
const impact = z.object({
  revision: string,
  countsByDepth: z.record(string, count).optional(),
  countsByType: z.record(string, count).optional(),
  items: z
    .object({
      id: string,
      type: string,
      depth: count,
      path: z.object({ from: string, relation: string, to: string, reversed: z.boolean() }).array(),
    })
    .array(),
  truncated: z.boolean(),
  cursor: string.optional(),
});
const writeProblem = z.object({
  code: string,
  path: string,
  reason: string,
  nextAction: string,
  expected: string.optional(),
});
const writeItem = z.object({
  ref: string.optional(),
  action: string,
  id: string,
  version: count,
  status: z.enum(["created", "updated", "unchanged", "deleted", "confirmed", "linked", "unlinked"]),
});
// Access revocation or cancellation can reduce a write result to its settlement receipt.
const write = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("committed"),
    written: z.boolean().optional(),
    replayed: z.boolean().optional(),
    results: writeItem.array().optional(),
    changedCount: count.optional(),
    unchanged: z.boolean().optional(),
  }),
  z.object({
    outcome: z.literal("rolled_back"),
    written: z.literal(false).optional(),
    problems: writeProblem.array().optional(),
    dryRun: z.literal(true).optional(),
    valid: z.literal(true).optional(),
  }),
  z.object({ outcome: z.literal("unknown") }),
]);

export const results = { types, search, show, batch, text, neighbors, impact, write };
