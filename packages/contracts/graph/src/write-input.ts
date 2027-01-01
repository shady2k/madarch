import { z } from "zod";

const readId = z.string().min(1);
export const GRAPH_WRITE_LIMITS = Object.freeze({ key: 128, writes: 100, fragments: 100 });
export const GRAPH_WRITE_PATTERNS = Object.freeze({
  key: /\S/,
  type: /^[a-z][a-z0-9-]*$/,
  label: /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/,
  digest: /^[a-f0-9]{64}$/,
});
export const GRAPH_WRITE_ACTIONS = ["create", "update", "relation.link", "relation.unlink", "confirm"] as const;
export const writeHeader = {
  key: readId
    .regex(GRAPH_WRITE_PATTERNS.key)
    // JSON Schema maxLength counts Unicode code points, not UTF-16 code units.
    .refine((key) => Array.from(key).length <= GRAPH_WRITE_LIMITS.key, "Write key is too long"),
  dryRun: z.boolean().optional(),
};
const sourceId = readId.refine((id) => !id.startsWith("@local:"), "Expected an existing source ID");
const writeGrounding = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("quote"), text: readId, author: readId, context: readId }),
  z.strictObject({ kind: z.literal("quote-ref"), id: sourceId }),
  z.strictObject({
    kind: z.literal("citation"),
    id: sourceId,
    source: readId,
    path: readId,
    commitSha: readId,
    lineStart: z.int().positive(),
    lineEnd: z.int().positive(),
    digest: z.string().regex(GRAPH_WRITE_PATTERNS.digest),
  }),
]);
export const graphGroundedWriteInput = z.strictObject({
  ...writeHeader,
  create: z.strictObject({
    type: z.string().regex(GRAPH_WRITE_PATTERNS.type),
    input: z.record(z.string(), z.json()),
    grounding: writeGrounding,
    field: readId.optional(),
    language: readId.optional(),
  }),
});
