const version = "1.0.0";
const code = { type: "string", pattern: "^[A-Z]{4}-[0-9]{4}$" } as const;
const event = <T extends Record<string, object>>(id: string, title: string, properties: T) =>
  ({
    slot: "event",
    id,
    eventVersion: version,
    locales: { en: { title } },
    payloadSchema: { type: "object", additionalProperties: false, required: Object.keys(properties), properties },
  }) as const;

export const pairingRequested = event("auth.pairing.requested", "Pairing requested", {
  code,
  adapter: { enum: ["cli", "mcp"] },
  expiresAt: { type: "string" },
});
export const pairingResolved = event("auth.pairing.resolved", "Pairing resolved", {
  code,
  decision: { enum: ["approved", "rejected"] },
});
export const tokensChanged = event("auth.tokens.changed", "Access tokens changed", {});
