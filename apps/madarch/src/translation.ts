import type { Plugin } from "@madarch/plugin-api";
import { createTranslation, translation } from "@madarch/plugin-translation";

const disabledAiPort = {
  isEnabled: () => false,
  translate: () => Promise.reject(new Error("AI translation port is disabled")),
};

export function withTranslation(wiring: {
  readonly plugins: readonly Plugin[];
  readonly grants: { readonly telemetry?: { readonly observeLogs: true } };
}) {
  return {
    plugins: [...wiring.plugins, createTranslation({ ai: disabledAiPort })],
    grants: { ...wiring.grants, translation: { read: [] as const, provide: [translation.name] } },
  };
}
