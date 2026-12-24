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
function fallback(dictionary: Dictionary | undefined, key: string, values?: Values): string {
  const count = values?.count;
  const form = count === undefined ? undefined : new Intl.PluralRules("en").select(Number(count));
  const phrase = (form ? dictionary?.[`${key}_${form}`] : undefined) ?? dictionary?.[key] ?? key;
  return phrase.replace(/{{\s*([\w-]+)\s*}}/g, (match, name: string) =>
    values && Object.hasOwn(values, name) ? String(values[name]) : match,
  );
}

export function messages(namespace: string, dictionaries: Dictionaries) {
  return (key: string, values?: Values): string =>
    runtime?.translate(namespace, dictionaries, key, values) ?? fallback(dictionaries.en, key, values);
}
export function enumLabel(owner: string, locales: Dictionaries | undefined, value: string): string {
  const key = `value-${value}`;
  return locales?.en?.[key] ? messages(`entity.${owner}`, locales)(key) : value;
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

export function lookupLabel(
  namespace: string,
  dictionaries: Dictionaries | undefined,
  key: string,
): string | undefined {
  if (!dictionaries) return undefined;
  const language = localization()?.language() ?? "en";
  if (requiredLabelLanguages.has(language) && !hasLabel(dictionaries[language], key)) return undefined;
  const label = messages(namespace, dictionaries)(key);
  return label.trim() && label !== key ? label : undefined;
}

export function missingLabel(
  plugin: string,
  key: string,
  direction: "forward" | "inverse" | "field" | "value",
): string {
  const language = localization()?.language() ?? "en";
  const diagnostic = { plugin, key, direction, language };
  console.error("Missing presentation translation", diagnostic);
  return language === "ru" ? "Название недоступно" : "Label unavailable";
}

export function declaredValueLabel(owner: string, locales: Dictionaries | undefined, value: string): string {
  const plugin = `entity.${owner}`;
  const key = `value-${value}`;
  return lookupLabel(plugin, locales, key) ?? missingLabel(plugin, key, "value");
}
