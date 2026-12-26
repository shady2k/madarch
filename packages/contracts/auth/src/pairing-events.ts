import { requestedSchema, resolvedSchema, tokensSchema } from "./pairing.operation-schemas.ts";

const event = (
  id: string,
  title: string,
  titleRu: string,
  payloadSchema: typeof requestedSchema | typeof resolvedSchema | typeof tokensSchema,
) =>
  ({
    slot: "event",
    id,
    eventVersion: "1.0.0",
    locales: { en: { title }, ru: { title: titleRu } },
    payloadSchema,
  }) as const;

export const pairingRequested = event(
  "auth.pairing.requested",
  "Pairing requested",
  "Запрос подключения",
  requestedSchema,
);
export const pairingResolved = event(
  "auth.pairing.resolved",
  "Pairing resolved",
  "Запрос подключения обработан",
  resolvedSchema,
);
export const tokensChanged = event(
  "auth.tokens.changed",
  "Access tokens changed",
  "Токены доступа изменены",
  tokensSchema,
);

export const tokenRejected = {
  slot: "event",
  id: "auth.token.rejected",
  eventVersion: "1.0.0",
  description: "Access token was rejected because it is revoked or expired",
  triggerable: false,
  locales: {
    en: {
      title: "Access token rejected",
      description: "Access token was rejected because it is revoked or expired",
    },
    ru: {
      title: "Токен доступа отклонён",
      description: "Токен доступа отклонён, потому что отозван или истёк",
    },
  },
} as const;

export const requestRejected = {
  slot: "event",
  id: "auth.request.rejected",
  eventVersion: "1.0.0",
  description: "Unauthorized request without a known token was rejected",
  triggerable: false,
  locales: {
    en: {
      title: "Unauthorized request rejected",
      description: "Unauthorized request without a known token was rejected",
    },
    ru: {
      title: "Запрос без доступа отклонён",
      description: "Запрос без известного токена отклонён",
    },
  },
} as const;
