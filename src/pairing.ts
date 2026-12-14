import { z } from 'zod';
import { accessActions, accessKinds } from './delegated-access.js';

export const pairingRequestLifetimeMs = 10 * 60_000;
export const accessExpiry = z.iso.datetime({ offset: true });
const validText = (value: string) => !value.includes('\0') && Buffer.from(value, 'utf8').toString('utf8') === value;
export const clientName = z.string().trim().min(1).max(120)
  .refine(validText, 'Supply a valid client label.');
export const productScope = z.enum(['current', 'all']);
export const pairingStart = z.strictObject({
  name: clientName,
  product: z.string().min(1).refine(validText).nullable().optional(),
  actions: accessActions.optional(),
  kinds: accessKinds.refine(values => values.every(validText)).optional(),
  expiresAt: accessExpiry.optional(),
});
export const pairingProposal = z.strictObject({
  product: pairingStart.shape.product.unwrap(),
  actions: accessActions.nullable(),
  kinds: accessKinds.nullable(),
  expiresAt: accessExpiry.nullable(),
});

export type PairingStart = z.infer<typeof pairingStart>;
export type PairingProposal = z.infer<typeof pairingProposal>;
