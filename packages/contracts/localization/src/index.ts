import type { ServiceToken } from "@madarch/plugin-api";

export const localizationAssets: ServiceToken<{ readonly entry: string }> = {
  name: "i18n.browser",
  version: "1.0.0",
};

export const localizationAssetPath = "/localization.js";

export interface BrowserLocalization {
  readonly start: (overlay: unknown) => Promise<() => void>;
}

export async function startLocalization(): Promise<void> {
  const { start } = (await import(localizationAssetPath)) as BrowserLocalization;
  const response = await fetch("/api/locales");
  if (!response.ok) throw new Error("Localization overlay unavailable");
  const stop = await start(await response.json());
  addEventListener("pagehide", (event) => {
    if (!event.persisted) stop();
  });
}
