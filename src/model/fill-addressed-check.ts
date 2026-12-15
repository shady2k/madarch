import { z } from 'zod';

export const addressedCheckPlan = z.strictObject({
  producer: z.string(),
  by: z.array(z.string()),
  reason: z.string(),
  evidence: z.string(),
  stopReason: z.string().optional(),
});
export type AddressedCheckPlan = z.infer<typeof addressedCheckPlan>;

const prefix = '~check~';

export function addressedCheckId(digest: string, producer: string): string {
  return `${prefix}${digest}~${producer}`;
}

// Keep the producer's ordinary identity available to the stage and host, including for split children.
export function addressedCheckProducer(id: string): string {
  if (!id.startsWith(prefix)) return id;
  const separator = id.indexOf('~', prefix.length);
  return separator === prefix.length + 64 ? id.slice(separator + 1) : id;
}
