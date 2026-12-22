import { mountLocalization, type BrowserLocalization } from "@madarch/contract-localization";
import { createInstance } from "i18next";
import { isLocaleOverlay, type Dictionaries, type Values } from "@madarch/contract-i18n";

const storageKey = "madarch.language";
function canonical(code: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(code)[0];
  } catch {
    return undefined;
  }
}
function savedLanguage(): string | null {
  return typeof localStorage === "undefined" ? null : localStorage.getItem(storageKey);
}
function persist(code: string): void {
  if (typeof localStorage !== "undefined") localStorage.setItem(storageKey, code);
}
function chooseLanguage(candidates: readonly string[], available: ReadonlySet<string>): string {
  const forms = candidates.flatMap((value) => {
    const code = canonical(value);
    return code ? [code, ...(code.includes("-") ? [code.split("-")[0] ?? code] : [])] : [];
  });
  return forms.find((code) => available.has(code)) ?? "en";
}
function availableLanguages(overlays: Readonly<Record<string, Dictionaries>>): Set<string> {
  const codes = Object.values(overlays).flatMap((dictionary) => Object.keys(dictionary));
  return new Set(["en", "ru", ...codes.flatMap((code) => canonical(code) ?? [])]);
}

export const bootLocalization: BrowserLocalization["start"] = async (input) => {
  const overlays = isLocaleOverlay(input) ? input : {};
  const available = availableLanguages(overlays);
  const candidates = [savedLanguage() ?? "", ...navigator.languages];
  const engine = createInstance();
  await engine.init({
    lng: chooseLanguage(candidates, available),
    fallbackLng: "en",
    resources: {},
    showSupportNotice: false,
    keySeparator: false,
    nsSeparator: false,
    interpolation: { escapeValue: false },
  });
  const runtime = {
    language: () => engine.language,
    languages: () => [...available],
    select: (value: string) => {
      const code = canonical(value);
      if (!code || !available.has(code)) return;
      persist(code);
      void engine.changeLanguage(code);
    },
    subscribe: (listener: () => void) => {
      engine.on("languageChanged", listener);
      return engine.off.bind(engine, "languageChanged", listener);
    },
    translate: createTranslator(engine, overlays),
  };
  return mountDocument(runtime, engine);
};
function mountDocument(runtime: Parameters<typeof mountLocalization>[0], release: { off(e: string): void }) {
  const root = document.documentElement;
  const previous = root.getAttribute("lang");
  const sync = () => (root.lang = runtime.language());
  sync();
  const unsubscribe = runtime.subscribe(sync);
  const unmount = mountLocalization(runtime, () => {
    unsubscribe();
    release.off("languageChanged");
    if (previous === null) root.removeAttribute("lang");
    else root.lang = previous;
  });
  const onPageHide = (event: PageTransitionEvent) => {
    if (!event.persisted) unmount();
  };
  window.addEventListener("pagehide", onPageHide);
  return () => {
    window.removeEventListener("pagehide", onPageHide);
    unmount();
  };
}
function createTranslator(engine: ReturnType<typeof createInstance>, overlays: Readonly<Record<string, Dictionaries>>) {
  const loaded = new Set<string>();
  return (namespace: string, dictionaries: Dictionaries, key: string, values?: Values): string => {
    if (!loaded.has(namespace)) {
      for (const [code, entries] of Object.entries(dictionaries)) engine.addResourceBundle(code, namespace, entries);
      for (const [code, entries] of Object.entries(overlays[namespace] ?? {})) {
        const language = canonical(code);
        if (language) engine.addResourceBundle(language, namespace, entries, true, true);
      }
      loaded.add(namespace);
    }
    const count = values?.count === undefined ? {} : { count: Number(values.count) };
    return engine.t(key, { ns: namespace, replace: values, ...count, defaultValue: key });
  };
}
