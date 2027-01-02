export interface AuthoringGuideText {
  readonly hints: Readonly<Record<string, string>>;
  readonly avoid: readonly string[];
  readonly example: string;
}

export interface AuthoringGuide {
  readonly fallback: "en";
  readonly locales: Readonly<Record<"en" | "ru", AuthoringGuideText>>;
}

export const MAX_AUTHORING_GUIDE_BYTES = 4096;
export const authoringGuideBytes = (value: object | undefined): number =>
  new TextEncoder().encode(JSON.stringify(value)).length;

const record = (value: unknown): value is object =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function validAvoid(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length >= 2 && value.length <= 3 && value.every(text);
}

function validHints(value: unknown): value is Readonly<Record<string, string>> {
  if (!record(value)) return false;
  const hints = Object.values(value);
  return hints.length > 0 && hints.every(text);
}

function guideText(value: unknown): value is AuthoringGuideText {
  return (
    record(value) &&
    "hints" in value &&
    validHints(value.hints) &&
    "avoid" in value &&
    validAvoid(value.avoid) &&
    "example" in value &&
    text(value.example)
  );
}

function guideLocales(value: unknown): value is AuthoringGuide["locales"] {
  return record(value) && "en" in value && guideText(value.en) && "ru" in value && guideText(value.ru);
}

function hasGuide(value: unknown): value is AuthoringGuide {
  return (
    record(value) && "fallback" in value && value.fallback === "en" && "locales" in value && guideLocales(value.locales)
  );
}

export function readAuthoringGuide(value: unknown): AuthoringGuide | undefined {
  if (!hasGuide(value)) return undefined;
  const { en, ru } = value.locales;
  return { fallback: "en", locales: { en, ru } };
}

export function localizeAuthoringGuide(value: unknown, language: string): AuthoringGuideText | undefined {
  const guide = readAuthoringGuide(value);
  if (!guide) return undefined;
  return guide.locales[language.trim().toLowerCase().split(/[-_]/)[0] === "ru" ? "ru" : guide.fallback];
}
