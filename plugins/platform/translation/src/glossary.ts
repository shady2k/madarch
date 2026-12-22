import { canonicalizeLocale } from "./digest.ts";
import type { Glossary, GlossaryEntry, GlossaryHint, LocaleTag } from "./types.ts";

function normalizeEntry(entry: GlossaryEntry): GlossaryEntry {
  const canonical = entry.canonical.trim();
  if (!canonical) throw new Error("Glossary entry canonical term must not be empty");
  const normalized: Record<string, string> = {};
  for (const [lang, value] of Object.entries(entry.translations)) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    normalized[canonicalizeLocale(lang)] = trimmed;
  }
  return {
    canonical,
    translations: Object.freeze(normalized),
    ...(entry.doNotTranslate !== undefined ? { doNotTranslate: entry.doNotTranslate } : {}),
  };
}

function resolveLangValue(translations: Readonly<Record<string, string>>, lang: LocaleTag): string | undefined {
  const exact = translations[lang];
  if (exact !== undefined) return exact;
  const base = lang.split("-")[0];
  return base ? translations[base] : undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsProtectedTerm(text: string, term: string): boolean {
  const escaped = escapeRegExp(term);
  const isWordLike = /^[A-Za-z0-9]/.test(term) && /[A-Za-z0-9]$/.test(term);
  if (!isWordLike) return text.includes(term);
  return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`).test(text);
}

export function findDistortedProtectedTerms(
  source: string,
  translated: string,
  protectedTerms: readonly string[],
): readonly string[] {
  const distorted: string[] = [];
  for (const term of protectedTerms) {
    if (!term || !containsProtectedTerm(source, term)) continue;
    if (!containsProtectedTerm(translated, term)) distorted.push(term);
  }
  return distorted;
}

export function createGlossary(initial: readonly GlossaryEntry[] = []): Glossary {
  const byCanonical = new Map<string, GlossaryEntry>();
  const upsert = (entry: GlossaryEntry): void => {
    const normalized = normalizeEntry(entry);
    byCanonical.set(normalized.canonical, normalized);
  };
  for (const entry of initial) upsert(entry);

  return {
    entries: () => [...byCanonical.values()],
    lookup(canonical, targetLang) {
      const entry = byCanonical.get(canonical.trim());
      if (!entry) return undefined;
      if (entry.doNotTranslate) return entry.canonical;
      return resolveLangValue(entry.translations, canonicalizeLocale(targetLang));
    },
    upsert,
    protectedTerms() {
      const locked: string[] = [];
      for (const entry of byCanonical.values()) {
        if (entry.doNotTranslate) locked.push(entry.canonical);
      }
      return locked;
    },
    formatHints(targetLang) {
      const lang = canonicalizeLocale(targetLang);
      const hints: GlossaryHint[] = [];
      for (const entry of byCanonical.values()) {
        if (entry.doNotTranslate) {
          hints.push({ canonical: entry.canonical, target: entry.canonical, locked: true });
          continue;
        }
        const target = resolveLangValue(entry.translations, lang);
        if (target) hints.push({ canonical: entry.canonical, target, locked: false });
      }
      return hints;
    },
  };
}
