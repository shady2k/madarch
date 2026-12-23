import { mountLocalization, type BrowserLocalization } from "@madarch/contract-localization";
import { createInstance, type i18n } from "i18next";
import { isLocaleOverlay, localization, type Dictionaries, type Values } from "@madarch/contract-i18n";
type Overlays = Readonly<Record<string, Dictionaries>>;
function canonical(code: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(code)[0];
  } catch {
    return undefined;
  }
}
function storage(value?: string): string | null | undefined {
  try {
    if (value !== undefined) localStorage.setItem("madarch.language", value);
    return value === undefined ? localStorage.getItem("madarch.language") : undefined;
  } catch {
    return undefined;
  }
}
function chooseLanguage(candidates: readonly string[], available: ReadonlySet<string>): string {
  const forms = candidates.flatMap((v) => [v, v.split("-")[0] ?? v]).map(canonical);
  return forms.find((code): code is string => code !== undefined && available.has(code)) ?? "en";
}
function availableLanguages(overlays: Overlays): Set<string> {
  const codes = Object.values(overlays).flatMap((d) => Object.keys(d).flatMap((c) => canonical(c) ?? []));
  return new Set(["en", "ru", ...codes]);
}
function mountRuntime(engine: i18n, overlays: Overlays, available: ReadonlySet<string>) {
  const runtime = {
    language: () => engine.language,
    languages: () => [...available],
    select: (value: string) => {
      const code = canonical(value);
      if (!code || !available.has(code)) return;
      storage(code);
      void engine.changeLanguage(code);
    },
    subscribe: (listener: () => void) => {
      engine.on("languageChanged", listener);
      return engine.off.bind(engine, "languageChanged", listener);
    },
    translate: createTranslator(engine, overlays),
  };
  const previous = document.documentElement.getAttribute("lang");
  const sync = () => (document.documentElement.lang = runtime.language());
  sync();
  const unsubscribe = runtime.subscribe(sync);
  return mountLocalization(runtime, () => {
    unsubscribe();
    engine.off("languageChanged");
    if (localization() !== runtime) return;
    if (previous === null) document.documentElement.removeAttribute("lang");
    else document.documentElement.lang = previous;
  });
}
export const bootLocalization: BrowserLocalization["start"] = async (input) => {
  const overlays = isLocaleOverlay(input) ? input : {},
    available = availableLanguages(overlays),
    candidates = [storage() ?? "", ...navigator.languages],
    engine = createInstance();
  let stop: (() => void) | undefined = () => {};
  const cleanup = () => {
    window.removeEventListener("pagehide", onPageHide);
    stop?.();
    stop = undefined;
    return true;
  };
  const active = () => stop !== undefined;
  const onPageHide = (event: PageTransitionEvent) => !event.persisted && cleanup();
  window.addEventListener("pagehide", onPageHide);
  try {
    await engine.init({
      lng: chooseLanguage(candidates, available),
      fallbackLng: "en",
      showSupportNotice: false,
      keySeparator: false,
      nsSeparator: false,
      interpolation: { escapeValue: false },
    });
  } catch (error) {
    cleanup();
    throw error;
  }
  if (!active()) return cleanup;
  stop = mountRuntime(engine, overlays, available);
  return cleanup;
};
function addBundles(engine: i18n, overlays: Overlays, namespace: string, dictionaries: Dictionaries) {
  for (const [code, entries] of Object.entries(dictionaries)) {
    engine.addResourceBundle(code, namespace, entries, true, false);
  }
  for (const [code, entries] of Object.entries(overlays[namespace] ?? {})) {
    const language = canonical(code);
    if (language) engine.addResourceBundle(language, namespace, entries, true, true);
  }
}
function createTranslator(engine: i18n, overlays: Overlays) {
  const loaded = new Map<string, WeakSet<Dictionaries>>();
  return (namespace: string, dictionaries: Dictionaries, key: string, values?: Values): string => {
    const seen = loaded.get(namespace) ?? new WeakSet<Dictionaries>();
    if (!loaded.has(namespace)) loaded.set(namespace, seen);
    if (!seen.has(dictionaries)) {
      addBundles(engine, overlays, namespace, dictionaries);
      seen.add(dictionaries);
    }
    const count = values?.count === undefined ? {} : { count: Number(values.count) };
    return engine.t(key, { ns: namespace, replace: values, ...count, defaultValue: key });
  };
}
