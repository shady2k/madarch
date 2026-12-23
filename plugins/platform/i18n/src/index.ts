import { localizationAssets } from "@madarch/contract-localization";
import type { Plugin } from "@madarch/plugin-api";
export const createI18n = (): Plugin => ({
  manifest: { version: "0.1.0", id: "i18n", requires: [], provides: [localizationAssets] },
  setup(ctx) {
    ctx.provide(localizationAssets, { entry: new URL("./browser-entry.ts", import.meta.url).pathname });
  },
});
