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

type GuideValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly GuideValue[]
  | { readonly [key: string]: GuideValue };
type GuideRecord = Record<string, GuideValue>;

const record = (value: GuideValue): value is GuideRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: GuideValue): value is string => typeof value === "string" && value.trim().length > 0;

function validAvoid(value: GuideValue): boolean {
  return Array.isArray(value) && value.length >= 2 && value.length <= 3 && value.every(text);
}

function guideText(value: unknown): value is AuthoringGuideText {
  return (
    record(value as GuideValue) &&
    record((value as GuideRecord)["hints"]) &&
    Object.keys((value as GuideRecord)["hints"] as GuideRecord).length > 0 &&
    Object.values((value as GuideRecord)["hints"] as GuideRecord).every(text) &&
    validAvoid((value as GuideRecord)["avoid"]) &&
    text((value as GuideRecord)["example"])
  );
}

export function readAuthoringGuide(value: unknown): AuthoringGuide | undefined {
  if (
    !record(value as GuideValue) ||
    (value as GuideRecord)["fallback"] !== "en" ||
    !record((value as GuideRecord)["locales"])
  )
    return undefined;
  const { en, ru } = (value as GuideRecord)["locales"] as GuideRecord;
  if (!guideText(en) || !guideText(ru)) return undefined;
  return { fallback: "en", locales: { en, ru } };
}

export function localizeAuthoringGuide(value: unknown, language: string): AuthoringGuideText | undefined {
  const guide = readAuthoringGuide(value);
  if (!guide) return undefined;
  return guide.locales[language.trim().toLowerCase().split(/[-_]/)[0] === "ru" ? "ru" : guide.fallback];
}
