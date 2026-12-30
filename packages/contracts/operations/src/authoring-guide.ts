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
export const authoringGuideBytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function validAvoid(value: unknown): boolean {
  return Array.isArray(value) && value.length >= 2 && value.length <= 3 && value.every(text);
}

function guideText(value: unknown): value is AuthoringGuideText {
  return (
    record(value) &&
    record(value["hints"]) &&
    Object.keys(value["hints"]).length > 0 &&
    Object.values(value["hints"]).every(text) &&
    validAvoid(value["avoid"]) &&
    text(value["example"])
  );
}

export function readAuthoringGuide(value: unknown): AuthoringGuide | undefined {
  if (!record(value) || value["fallback"] !== "en" || !record(value["locales"])) return undefined;
  const { en, ru } = value["locales"];
  if (!guideText(en) || !guideText(ru)) return undefined;
  return { fallback: "en", locales: { en, ru } };
}

export function localizeAuthoringGuide(value: unknown, language: string): AuthoringGuideText | undefined {
  const guide = readAuthoringGuide(value);
  if (!guide) return undefined;
  return guide.locales[language.trim().toLowerCase().split(/[-_]/)[0] === "ru" ? "ru" : guide.fallback];
}
