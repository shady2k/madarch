import type { RawWorkspaceRecord } from "@madarch/contract-workspace-state";

const DEFAULT_CONTENT_LANGUAGE = "en";

const GRANDFATHERED = [
  "art-lojban",
  "cel-gaulish",
  "en-GB-oed",
  "i-ami",
  "i-bnn",
  "i-default",
  "i-enochian",
  "i-hak",
  "i-klingon",
  "i-lux",
  "i-mingo",
  "i-navajo",
  "i-pwn",
  "i-tao",
  "i-tay",
  "i-tsu",
  "no-bok",
  "no-nyn",
  "sgn-BE-FR",
  "sgn-BE-NL",
  "sgn-CH-DE",
  "zh-guoyu",
  "zh-hakka",
  "zh-min",
  "zh-min-nan",
  "zh-xiang",
] as const;

const GRANDFATHERED_MAP = new Map<string, string>(GRANDFATHERED.map((tag) => [tag.toLowerCase(), tag]));
const PRIVATE_USE_RE = /^x(?:-[a-z0-9]{1,8})+$/i;
const LANGTAG_RE =
  /^(?<lang>[a-z]{2,3}(?:-[a-z]{3}){0,3}|[a-z]{4}|[a-z]{5,8})(?:-(?<script>[a-z]{4}))?(?:-(?<region>[a-z]{2}|[0-9]{3}))?(?<variants>(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*)(?<extensions>(?:-[0-9a-wy-z](?:-[a-z0-9]{2,8})+)*)(?<privateuse>-x(?:-[a-z0-9]{1,8})+)?$/i;

function hasUnique(items: readonly string[]): boolean {
  return new Set(items).size === items.length;
}

function hasValidVariants(raw: string): boolean {
  if (!raw) return true;
  return hasUnique(raw.slice(1).toLowerCase().split("-"));
}

function hasValidExtensions(raw: string): boolean {
  if (!raw) return true;
  const parts = raw.slice(1).toLowerCase().split("-");
  const singletons = parts.filter((part) => part.length === 1);
  return hasUnique(singletons);
}

const titleCase = (raw: string): string => raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();

function formatSubtags(groups: Record<string, string | undefined>): string[] {
  const tail = [groups.variants, groups.extensions, groups.privateuse]
    .filter((item): item is string => Boolean(item))
    .map((item) => item.slice(1).toLowerCase());
  return [
    ...(groups.script ? [titleCase(groups.script)] : []),
    ...(groups.region ? [groups.region.toUpperCase()] : []),
    ...tail,
  ];
}

function formatLangTag(groups: Record<string, string | undefined>): string {
  const lang = groups.lang;
  if (!lang || !hasValidVariants(groups.variants ?? "") || !hasValidExtensions(groups.extensions ?? "")) {
    throw new Error("Invalid contentLanguage");
  }
  return [lang.toLowerCase(), ...formatSubtags(groups)].join("-");
}

function normalizeContentLanguage(value: string): string {
  if (typeof value !== "string") throw new Error("Invalid contentLanguage");
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) throw new Error("Invalid contentLanguage");
  const grandfathered = GRANDFATHERED_MAP.get(trimmed.toLowerCase());
  if (grandfathered) return grandfathered;
  if (PRIVATE_USE_RE.test(trimmed)) return trimmed.toLowerCase();
  const match = LANGTAG_RE.exec(trimmed);
  if (!match?.groups) throw new Error("Invalid contentLanguage");
  return formatLangTag(match.groups);
}

export function parseOptionalContentLanguage(value: RawWorkspaceRecord["contentLanguage"]): string | undefined {
  return value === undefined ? undefined : normalizeContentLanguage(value);
}

export function readStrictContentLanguage(value: RawWorkspaceRecord["contentLanguage"]): string {
  return value === undefined ? DEFAULT_CONTENT_LANGUAGE : normalizeContentLanguage(value);
}

export function readContentLanguage(value: RawWorkspaceRecord["contentLanguage"]): string {
  if (value === undefined) return DEFAULT_CONTENT_LANGUAGE;
  try {
    return normalizeContentLanguage(value);
  } catch {
    return DEFAULT_CONTENT_LANGUAGE;
  }
}

// Legacy content languages can include valid BCP 47 tags unsupported by Intl.
function canonicalSource(value: string): string {
  try {
    return Intl.getCanonicalLocales(value)[0] ?? value;
  } catch {
    return value;
  }
}

export function normalizeTranslationLanguages(value: readonly string[], source: string): readonly string[] {
  const sourceTag = canonicalSource(source);
  const targets = new Set<string>();
  for (const item of value) {
    const canonical = Intl.getCanonicalLocales(item.trim())[0];
    if (!canonical) throw new Error("Invalid translationLanguages");
    if (canonical !== sourceTag) targets.add(canonical);
  }
  return Object.freeze([...targets]);
}
export function normalizeTranslationLanguagesLenient(value: readonly string[], source: string): readonly string[] {
  const sourceTag = canonicalSource(source);
  const targets = new Set<string>();
  for (const item of value) {
    try {
      const canonical = Intl.getCanonicalLocales(item.trim())[0];
      if (canonical && canonical !== sourceTag) targets.add(canonical);
    } catch {
      // ignore corrupted stored language tags in lenient reads
    }
  }
  return Object.freeze([...targets]);
}

const DEFAULT_TIME_ZONE = "UTC";

function normalizeTimeZoneValue(value: string): string {
  if (typeof value !== "string") throw new Error("Invalid timeZone");
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) throw new Error("Invalid timeZone");
  try {
    return Intl.DateTimeFormat(undefined, { timeZone: trimmed }).resolvedOptions().timeZone || trimmed;
  } catch {
    throw new Error("Invalid timeZone");
  }
}

export function parseOptionalTimeZone(value: RawWorkspaceRecord["timeZone"]): string | undefined {
  return value === undefined ? undefined : normalizeTimeZoneValue(value);
}

export function readStrictTimeZone(value: RawWorkspaceRecord["timeZone"]): string {
  return value === undefined ? DEFAULT_TIME_ZONE : normalizeTimeZoneValue(value);
}

export function readTimeZone(value: RawWorkspaceRecord["timeZone"]): string {
  if (value === undefined) return DEFAULT_TIME_ZONE;
  try {
    return normalizeTimeZoneValue(value);
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}
