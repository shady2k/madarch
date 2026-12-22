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
  const start = pending.then(() => activateLocalization(overlay));
  pending = start.catch(() => undefined);
  return start;
}

async function activateLocalization(overlay: unknown): Promise<void> {
  stopActive?.();
  if (!browser) return;
  let stop: (() => void) | undefined;
  const cleanup = () => {
    window.removeEventListener("pagehide", onPageHide);
    stopActive = undefined;
    stop?.();
  };
  const onPageHide = (event: PageTransitionEvent) => {
    if (!event.persisted) cleanup();
  };
  stopActive = cleanup;
  window.addEventListener("pagehide", onPageHide);
  try {
    stop = await browser.start(overlay);
    if (stopActive !== cleanup) stop();
  } catch (error) {
    if (stopActive === cleanup) cleanup();
    throw error;
  }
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
