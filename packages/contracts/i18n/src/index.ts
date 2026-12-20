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
export function installLocalization(value: Localization): void {
  runtime = value;
}
export function localization(): Localization | undefined {
  return runtime;
}
export function messages(namespace: string, dictionaries: Dictionaries) {
  return (key: string, values?: Values): string =>
    runtime?.translate(namespace, dictionaries, key, values) ?? dictionaries.en?.[key] ?? key;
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
