export type LanguageCode = string;
export type Dictionary = Readonly<Record<string, string>>;
export type Dictionaries = Readonly<Record<LanguageCode, Dictionary>>;
export type Values = Readonly<Record<string, string | number>>;

export interface Localization {
  readonly language: () => LanguageCode;
  readonly languages: () => readonly LanguageCode[];
  readonly select: (code: LanguageCode) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly translate: (namespace: string, dictionaries: Dictionaries, key: string, values?: Values) => string;
}

let runtime: Localization | undefined;
export function installLocalization(value: Localization | undefined): void {
  runtime = value;
}
export const localization = (): Localization | undefined => runtime;
function dictionaryText(dictionary: Dictionary | undefined, key: string): string | undefined {
  return dictionary && Object.hasOwn(dictionary, key) ? dictionary[key] : undefined;
}
function fallback(dictionary: Dictionary | undefined, key: string, values?: Values): string | undefined {
  const count = values?.count;
  const form = count === undefined ? undefined : new Intl.PluralRules("en").select(Number(count));
  const phrase = (form ? dictionaryText(dictionary, `${key}_${form}`) : undefined) ?? dictionaryText(dictionary, key);
  return phrase?.replace(/{{\s*([\w-]+)\s*}}/g, (match, name: string) =>
    values && Object.hasOwn(values, name) ? String(values[name]) : match,
  );
}

export function messages(namespace: string, dictionaries: Dictionaries) {
  return (key: string, values?: Values): string => {
    const label = runtime
      ? runtime.translate(namespace, dictionaries, key, values)
      : fallback(dictionaries.en, key, values);
    return label?.trim() && label !== key ? label : missingLabel(namespace, key);
  };
}

export function enumLabel(owner: string, locales: Dictionaries | undefined, value: string): string {
  return declaredValueLabel(owner, locales, value);
}
export function translateDefault(metadata: object | undefined, key: string, value: string): string {
  if (!metadata || typeof metadata !== "object") return value;
  if (!("namespace" in metadata) || typeof metadata.namespace !== "string" || !("locales" in metadata)) return value;
  const namespace = metadata.namespace;
  const locales = readDictionaries(namespace, { [namespace]: metadata.locales });
  return locales ? translateMatchingDefault(namespace, locales, key, value) : value;
}

function translateMatchingDefault(namespace: string, locales: Dictionaries, key: string, value: string): string {
  return locales.en?.[key] === value ? messages(namespace, locales)(key) : value;
}

type I18nValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly I18nValue[]
  | { readonly [key: string]: I18nValue };
function object(value: I18nValue): value is Readonly<Record<string, I18nValue>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function localeTag(value: string): boolean {
  try {
    return Intl.getCanonicalLocales(value).length === 1;
  } catch {
    return false;
  }
}
export const isLocaleOverlay = (value: unknown): value is Readonly<Record<string, Dictionaries>> => {
  const overlay = value as I18nValue;
  return (
    object(overlay) &&
    Object.values(overlay).every(
      (dictionary) =>
        object(dictionary) &&
        Object.entries(dictionary).every(
          ([code, entries]) =>
            localeTag(code) && object(entries) && Object.values(entries).every((text) => typeof text === "string"),
        ),
    )
  );
};

export { entityLabelKeys, missingEntityLabels } from "./entity.ts";

function hasLabel(dictionary: Dictionary | undefined, key: string): boolean {
  return Boolean(dictionary && Object.hasOwn(dictionary, key) && dictionary[key]?.trim());
}

const requiredLabelLanguages = new Set(["en", "ru"]);
const currentLanguage = () => localization()?.language() ?? "en";
const baseLanguage = () => currentLanguage().split("-")[0] ?? "en";

export function lookupLabel(
  namespace: string,
  dictionaries: Dictionaries | undefined,
  key: string,
): string | undefined {
  if (!dictionaries) return undefined;
  const language = baseLanguage();
  if (requiredLabelLanguages.has(language) && !hasLabel(dictionaries[language], key)) return undefined;
  const label = runtime ? runtime.translate(namespace, dictionaries, key) : fallback(dictionaries.en, key);
  return label?.trim() && label !== key ? label : undefined;
}

export function missingLabel(
  plugin: string,
  key: string,
  direction: "forward" | "inverse" | "field" | "value" | "title" = "value",
  quiet = false,
): string {
  const language = currentLanguage();
  if (!quiet) {
    const diagnostic = { plugin, key, direction, language };
    console.error("Missing presentation translation", diagnostic);
  }
  return language.split("-")[0] === "ru" ? "Название недоступно" : "Label unavailable";
}

export function declaredValueLabel(owner: string, locales: Dictionaries | undefined, value: string): string {
  const plugin = `entity.${owner}`;
  const key = `value-${value}`;
  return lookupLabel(plugin, locales, key) ?? missingLabel(plugin, key, "value");
}

function readDictionaries(namespace: string, overlay: object): Dictionaries | undefined {
  return isLocaleOverlay(overlay) ? overlay[namespace] : undefined;
}

/** Metadata received from the plugin registry is untrusted at the UI boundary. */
export function lookupMetadataTitle(plugin: string, key: string, locales: I18nValue): string | undefined {
  const namespace = `${plugin}:${key}`;
  return lookupLabel(namespace, readDictionaries(namespace, { [namespace]: locales }), "title");
}

export function metadataTitle(plugin: string, key: string, locales: I18nValue, quiet = false): string {
  return lookupMetadataTitle(plugin, key, locales) ?? missingLabel(plugin, key, "title", quiet);
}

export function lookupRecordTitle(title: string | undefined, id?: string): string | undefined {
  const label = typeof title === "string" ? title.trim() : "";
  return label && label !== id && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(label) ? label : undefined;
}

export function recordTitle(plugin: string, title: string | undefined, id?: string, quiet = false): string {
  return lookupRecordTitle(title, id) ?? missingLabel(plugin, typeof id === "string" ? id : "title", "title", quiet);
}

export function catalogTitle(
  topic: string,
  entry: {
    readonly owner?: string;
    readonly locales?: { readonly [language: string]: Readonly<{ title: string; description?: string | undefined }> };
  },
  viewer: string,
  quiet = false,
): string {
  return metadataTitle(entry.owner ?? viewer, topic, entry.locales, quiet);
}
