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
export function translateDefault(metadata: unknown, key: string, value: string): string {
  if (!metadata || typeof metadata !== "object") return value;
  const { namespace, locales } = metadata as { namespace?: unknown; locales?: Dictionaries };
  return typeof namespace === "string" && locales?.en?.[key] === value ? messages(namespace, locales)(key) : value;
}

function object(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function localeTag(value: string): boolean {
  try {
    return Intl.getCanonicalLocales(value).length === 1;
  } catch {
    return false;
  }
}
export const isLocaleOverlay = (value: unknown): value is Readonly<Record<string, Dictionaries>> =>
  object(value) &&
  Object.values(value).every(
    (dictionary) =>
      object(dictionary) &&
      Object.entries(dictionary).every(
        ([code, entries]) =>
          localeTag(code) && object(entries) && Object.values(entries).every((text) => typeof text === "string"),
      ),
  );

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
): string {
  const language = currentLanguage();
  const diagnostic = { plugin, key, direction, language };
  console.error("Missing presentation translation", diagnostic);
  return language.split("-")[0] === "ru" ? "Название недоступно" : "Label unavailable";
}

export function declaredValueLabel(owner: string, locales: Dictionaries | undefined, value: string): string {
  const plugin = `entity.${owner}`;
  const key = `value-${value}`;
  return lookupLabel(plugin, locales, key) ?? missingLabel(plugin, key, "value");
}

/** Metadata received from the plugin registry is untrusted at the UI boundary. */
export function metadataTitle(plugin: string, key: string, locales: unknown): string {
  const overlay = { [plugin]: locales };
  const label = isLocaleOverlay(overlay) ? lookupLabel(plugin, overlay[plugin], "title") : undefined;
  return label ?? missingLabel(plugin, key, "title");
}

export function recordTitle(plugin: string, title: unknown, id?: unknown): string {
  const label = typeof title === "string" ? title.trim() : "";
  return label && label !== id && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(label)
    ? label
    : missingLabel(plugin, typeof id === "string" ? id : "title", "title");
}

export function catalogTitle(topic: string, entry: unknown, viewer: string): string {
  const owner = object(entry) && typeof entry.owner === "string" ? entry.owner : viewer;
  const namespace = `${owner}:${topic}`;
  const overlay = { [namespace]: object(entry) ? entry.locales : undefined };
  const label = isLocaleOverlay(overlay) ? lookupLabel(namespace, overlay[namespace], "title") : undefined;
  return label ?? missingLabel(owner, topic, "title");
}
