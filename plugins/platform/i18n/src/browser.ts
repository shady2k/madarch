import { createInstance } from "i18next";
import { isLocaleOverlay, installLocalization, type Dictionaries, type Values } from "@madarch/contract-i18n";

const storageKey = "madarch.language";

function canonical(code: string): string | undefined {
  try {
    return Intl.getCanonicalLocales(code)[0];
  } catch {
    return undefined;
  }
}

function savedLanguage(): string | null {
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

function persist(code: string): void {
  try {
    localStorage.setItem(storageKey, code);
  } catch {
    // The preference remains available in the current page.
  }
}

function chooseLanguage(candidates: readonly string[], available: ReadonlySet<string>): string {
  for (const value of candidates) {
    const code = canonical(value);
    const base = code?.split("-")[0];
    if (code && available.has(code)) return code;
    if (base && available.has(base)) return base;
  }
  return "en";
}

function availableLanguages(overlays: Readonly<Record<string, Dictionaries>>): Set<string> {
  const codes = Object.values(overlays).flatMap((dictionary) => Object.keys(dictionary));
  return new Set(["en", "ru", ...codes.flatMap((code) => canonical(code) ?? [])]);
}

export async function bootLocalization(input: unknown): Promise<void> {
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
  const sync = (code: string) => {
    document.documentElement.lang = code;
  };
  sync(engine.language);
  engine.on("languageChanged", sync);
  installLocalization({
    language: () => engine.language,
    languages: () => [...available],
    select: (value) => {
      const code = canonical(value);
      if (!code || !available.has(code)) return;
      persist(code);
      void engine.changeLanguage(code);
    },
    subscribe: (listener) => {
      engine.on("languageChanged", listener);
      return () => {
        engine.off("languageChanged", listener);
      };
    },
    translate: createTranslator(engine, overlays),
  });
}

function createTranslator(engine: ReturnType<typeof createInstance>, overlays: Readonly<Record<string, Dictionaries>>) {
  const loaded = new Set<string>();
  return (namespace: string, dictionaries: Dictionaries, key: string, values?: Values): string => {
    if (!loaded.has(namespace)) {
      for (const [code, entries] of Object.entries(dictionaries)) {
        engine.addResourceBundle(code, namespace, entries);
      }
      for (const [code, entries] of Object.entries(overlays[namespace] ?? {})) {
        const language = canonical(code);
        if (language) engine.addResourceBundle(language, namespace, entries, true, true);
      }
      loaded.add(namespace);
    }
    return engine.t(key, {
      ns: namespace,
      replace: values,
      ...(values?.count !== undefined ? { count: Number(values.count) } : {}),
      defaultValue: key,
    });
  };
}
