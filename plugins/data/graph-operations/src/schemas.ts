import { z } from "zod";
export const DEFAULT_KINDS = ["support", "revoke"] as const;
const isoDate = z.iso.datetime({ offset: true });
const cursorOpt = z.string().min(1).optional();
const limitOpt = z.number().int().positive().max(1000).optional();
export const readSchema = z.object({ cursor: cursorOpt, limit: limitOpt, asOf: isoDate.optional() }).strict();
const fact = z.unknown().refine((v) => v !== undefined, "Fact required");
const supportChangeSchema = z
  .object({
    kind: z.literal("support"),
    value: z.object({ id: z.string().min(1), fact, validFrom: isoDate }).strict(),
  })
  .strict();
const revokeChangeSchema = z
  .object({
    kind: z.literal("revoke"),
    value: z.object({ id: z.string().min(1), revokedAt: isoDate }).strict(),
  })
  .strict();
const KIND_SCHEMAS = {
  support: supportChangeSchema,
  revoke: revokeChangeSchema,
} as const;
export function makeApplySchema(allowedKinds: readonly string[]) {
  if (!allowedKinds.length) throw new Error("Invalid allowedKinds");
  const selected = new Set<keyof typeof KIND_SCHEMAS>();
  for (const kind of allowedKinds) {
    if (kind !== "support" && kind !== "revoke") throw new Error("Invalid allowedKinds");
    selected.add(kind);
  }
  const [first, second] = [...selected].map((k) => KIND_SCHEMAS[k]);
  if (!first) throw new Error("Invalid allowedKinds");
  const changeSchema = second ? z.discriminatedUnion("kind", [first, second]) : first;
  return z
    .object({
      requestId: z.string().min(1),
      changes: z.array(changeSchema),
    })
    .strict();
}
