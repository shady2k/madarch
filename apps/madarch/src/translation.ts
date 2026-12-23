import { aiFor } from "@madarch/contract-ai";
import { operations as operationsToken } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { createTranslation, translation } from "@madarch/plugin-translation";

const TRANSLATION_AI = aiFor("translation");

export function withTranslation(wiring: {
  readonly plugins: readonly Plugin[];
  readonly grants: { readonly telemetry?: { readonly observeLogs: true } };
}) {
  return {
    plugins: [...wiring.plugins, createTranslation({ aiConsumerId: "translation", operations: operationsToken })],
    grants: {
      ...wiring.grants,
      translation: { read: [TRANSLATION_AI.name, operationsToken.name] as const, provide: [translation.name] },
    },
  };
}

