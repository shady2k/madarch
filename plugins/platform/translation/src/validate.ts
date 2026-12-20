import { canonicalizeLocale } from "./digest.ts";
import { findDistortedProtectedTerms } from "./glossary.ts";
import type { LocaleTag, UiCatalogEntry, UiPluralForms, ValidationIssue } from "./types.ts";

const PLACEHOLDER_RE = /\{\{\s*[A-Za-z_][A-Za-z0-9_.-]*\s*\}\}|\{[A-Za-z_][A-Za-z0-9_.-]*\}/g;

export function extractPlaceholders(text: string): readonly string[] {
  const matches = text.match(PLACEHOLDER_RE);
  if (!matches) return [];
  return matches.map((token) => token.replace(/\s+/g, "")).sort();
}

function validatePlaceholders(key: string, source: string, translated: string): ValidationIssue | null {
  const expected = extractPlaceholders(source);
  const actual = extractPlaceholders(translated);
  if (expected.length === actual.length && expected.every((v, i) => v === actual[i])) return null;
  return {
    key,
    code: "placeholder_mismatch",
    detail: `Expected placeholders [${expected.join(", ")}], got [${actual.join(", ")}]`,
  };
}

export function requiredPluralCategories(lang: LocaleTag): readonly Intl.LDMLPluralRule[] {
  const canonical = canonicalizeLocale(lang);
  return new Intl.PluralRules(canonical).resolvedOptions().pluralCategories;
}

export function isPluralEntry(entry: UiCatalogEntry): entry is UiPluralForms {
  return typeof entry === "object";
}

function pickSourcePluralTemplate(source: UiPluralForms): string {
  if (typeof source.other === "string") return source.other;
  for (const value of Object.values(source)) {
    if (typeof value === "string") return value;
  }
  return "";
}

function validateTextEntry(
  key: string,
  source: string,
  translated: string,
  protectedTerms: readonly string[],
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const ph = validatePlaceholders(key, source, translated);
  if (ph) issues.push(ph);
  const distorted = findDistortedProtectedTerms(source, translated, protectedTerms);
  if (distorted.length > 0) {
    issues.push({
      key,
      code: "protected_term_distorted",
      detail: `Protected terms altered or missing: ${distorted.join(", ")}`,
    });
  }
  return issues;
}

function validatePluralForms(
  lang: LocaleTag,
  key: string,
  source: UiPluralForms,
  translated: UiPluralForms,
  protectedTerms: readonly string[],
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const required = requiredPluralCategories(lang);
  const template = pickSourcePluralTemplate(source);
  for (const category of required) {
    const value = translated[category];
    if (typeof value !== "string" || value.trim().length === 0) {
      issues.push({
        key,
        code: "missing_plural_form",
        detail: `Missing required plural form "${category}" for locale ${canonicalizeLocale(lang)}`,
      });
      continue;
    }
    const sourceText = source[category] ?? template;
    issues.push(...validateTextEntry(`${key}.${category}`, sourceText, value, protectedTerms));
  }
  return issues;
}

export function validateUiEntry(
  lang: LocaleTag,
  key: string,
  source: UiCatalogEntry,
  translated: UiCatalogEntry | undefined,
  protectedTerms: readonly string[],
): readonly ValidationIssue[] {
  if (translated === undefined) {
    return [{ key, code: "invalid_entry_shape", detail: "Missing translated entry" }];
  }
  if (isPluralEntry(source)) {
    if (!isPluralEntry(translated)) {
      return [{ key, code: "invalid_entry_shape", detail: "Expected plural object for plural source entry" }];
    }
    return validatePluralForms(lang, key, source, translated, protectedTerms);
  }
  if (typeof translated !== "string") {
    return [{ key, code: "invalid_entry_shape", detail: "Expected string for scalar source entry" }];
  }
  if (source.trim().length > 0 && translated.trim().length === 0) {
    return [{ key, code: "invalid_entry_shape", detail: "Empty translation for non-empty source entry" }];
  }
  return validateTextEntry(key, source, translated, protectedTerms);
}
