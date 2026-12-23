import { findDistortedProtectedTerms } from "./glossary.ts";
import type { FieldPolicy, ValidationIssue } from "./types.ts";

const IDENTIFIER_OR_CODE_RE =
  /^(?:[a-z][a-z0-9]*[_-][a-z0-9_-]+|[A-Z]{2,10}-\d+|[0-9a-f]{8}-[0-9a-f-]{27,}|[0-9a-f]{40})$/;
const PATH_OR_URL_RE = /^(?:https?:\/\/\S+|\/[^\s]+|\.{1,2}\/[^\s]+|[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)$/;
const FENCED_CODE_RE = /```[\s\S]*?```/g;
const INLINE_CODE_RE = /`[^`\n]+`/g;
const ISSUE_ID_RE = /\b[A-Z]{2,10}-\d+\b/g;

function isNonTranslatableValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (IDENTIFIER_OR_CODE_RE.test(trimmed) && !/\s/.test(trimmed)) return true;
  if (PATH_OR_URL_RE.test(trimmed)) return true;
  return false;
}

function permits(name: string, policy?: FieldPolicy): boolean {
  return !policy?.skipFields?.includes(name) && (policy?.translatableFields?.includes(name) ?? true);
}

export function isTranslatableField(
  name: string,
  value: unknown,
  schemaAllowed?: readonly string[],
  policy?: FieldPolicy,
): value is string {
  return (
    typeof value === "string" &&
    Boolean(schemaAllowed?.includes(name)) &&
    permits(name, policy) &&
    !isNonTranslatableValue(value)
  );
}

export function extractProtectedTextTokens(text: string): readonly string[] {
  const tokens = new Set<string>();
  for (const regex of [FENCED_CODE_RE, INLINE_CODE_RE, ISSUE_ID_RE]) {
    const matches = text.match(regex);
    if (!matches) continue;
    for (const match of matches) tokens.add(match);
  }
  return [...tokens];
}

export function validateGraphTranslation(
  field: string,
  source: string,
  translated: string,
  glossaryProtected: readonly string[],
): readonly ValidationIssue[] {
  const protectedTokens = [...new Set([...glossaryProtected, ...extractProtectedTextTokens(source)])];
  const distorted = findDistortedProtectedTerms(source, translated, protectedTokens);
  if (distorted.length === 0) return [];
  return [
    {
      key: field,
      code: "protected_term_distorted",
      detail: `Protected tokens altered or missing: ${distorted.join(", ")}`,
    },
  ];
}
