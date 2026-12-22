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

export async function startLocalization(overlay: unknown): Promise<void> {
  if (!browser) return;
  const stop = await browser.start(overlay);
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) stop();
  });
}

export function mountLocalization(runtime: Localization, release: () => void): () => void {
  const root = document.documentElement;
  const previous = root.getAttribute("lang");
  const sync = () => {
    root.lang = runtime.language();
  };
  sync();
  const unsubscribe = runtime.subscribe(sync);
  installLocalization(runtime);
  return () => {
    unsubscribe();
    release();
    if (localization() !== runtime) return;
    installLocalization(undefined);
    if (previous === null) root.removeAttribute("lang");
    else root.lang = previous;
  };
}
