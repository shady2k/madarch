import { installLocalization, localization, type Localization } from "@madarch/contract-i18n";
import type { ServiceToken } from "@madarch/plugin-api";

export const localizationAssets: ServiceToken<{ readonly entry: string }> = {
  name: "i18n.browser",
  version: "1.0.0",
};

export const localizationAssetPath = "/localization.js";

export interface BrowserLocalization {
  readonly start: (overlay: unknown) => Promise<() => void>;
}

let browser: BrowserLocalization | undefined;

export function registerLocalization(provider: BrowserLocalization): void {
  browser = provider;
}

let pending = Promise.resolve();
let stopActive: (() => void) | undefined;

export function startLocalization(overlay: unknown): Promise<void> {
  const start = pending.then(async () => {
    stopActive?.();
    stopActive = undefined;
    if (!browser) return;
    const stop = await browser.start(overlay);
    stopActive = stop;
  });
  pending = start.catch(() => undefined);
  return start;
}

export function mountLocalization(runtime: Localization, release: () => void): () => void {
  installLocalization(runtime);
  return () => {
    release();
    if (localization() !== runtime) return;
    installLocalization(undefined);
  };
}
