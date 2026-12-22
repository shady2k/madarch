import { localizationAssets } from "@madarch/contract-localization";
import type { Plugin } from "@madarch/plugin-api";

export function createI18n(): Plugin {
  return {
    manifest: { id: "i18n", requires: [], provides: [localizationAssets.name] },
    setup(ctx) {
      ctx.provide(localizationAssets, {
        entry: new URL("./browser-entry.ts", import.meta.url).pathname,
      });
    },
  };
}
