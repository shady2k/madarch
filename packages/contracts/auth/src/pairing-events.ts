import { requestedSchema, resolvedSchema, tokensSchema } from "./pairing.operation-schemas.ts";

const event = (
  id: string,
  title: string,
  payloadSchema: typeof requestedSchema | typeof resolvedSchema | typeof tokensSchema,
) => ({ slot: "event", id, eventVersion: "1.0.0", locales: { en: { title } }, payloadSchema }) as const;

export const pairingRequested = event("auth.pairing.requested", "Pairing requested", requestedSchema);
export const pairingResolved = event("auth.pairing.resolved", "Pairing resolved", resolvedSchema);
export const tokensChanged = event("auth.tokens.changed", "Access tokens changed", tokensSchema);
