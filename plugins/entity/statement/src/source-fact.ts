import { z } from "zod";

const text = z.string().optional().catch(undefined);
const version = z.number().optional().catch(undefined);
const approval = z.object({
  version,
  textDigest: text,
  sourceId: text,
  sourceLocator: text,
  sourceDigest: text,
  entityId: text,
  fragmentField: text,
  fragmentId: text,
  fragmentDigest: text,
});
const value = z.object({
  id: z.string(),
  version,
  acceptance: text,
  freshness: text,
  text,
  decision: text,
  title: text,
});

// The public graph row projection does not carry owner approval metadata.
export const sourceFact = z
  .object({
    fact: z.object({
      value,
      ownerCreated: z.literal(true).optional().catch(undefined),
      ownerApproval: approval.optional().catch(undefined),
    }),
  })
  .transform(({ fact }) => fact);

export type SourceFact = z.output<typeof sourceFact>;
export type SourceApproval = z.output<typeof approval>;
