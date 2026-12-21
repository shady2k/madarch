import { findDistortedProtectedTerms } from "./glossary.ts";
import type { FieldPolicy, ValidationIssue } from "./types.ts";

const NON_TRANSLATABLE_NAMES = new Set([
  "id",
  "uid",
  "key",
  "slug",
  "code",
  "status",
  "state",
  "kind",
  "type",
  "format",
  "priority",
  "mode",
  "visibility",
  "origin",
  "lang",
  "language",
  "locale",
  "sourcelang",
  "path",
  "filepath",
  "dir",
  "directory",
  "url",
  "uri",
  "href",
  "sha",
  "commit",
  "digest",
  "checksum",
  "sql",
  "ddl",
  "snippet",
  "command",
  "quote",
  "verbatim",
  "citation",
  "excerpt",
  "relations",
  "edges",
  "links",
  "refs",
]);

const NON_TRANSLATABLE_SUFFIX_RE = /(?:Id|_id|Ids|_ids|Ref|Refs|Path|Url|Uri|Sha|Digest|Hash|Code|Status)$/;
const IDENTIFIER_OR_CODE_RE =
  /^(?:[a-z][a-z0-9]*[_-][a-z0-9_-]+|[A-Z]{2,10}-\d+|[0-9a-f]{8}-[0-9a-f-]{27,}|[0-9a-f]{40})$/;
const PATH_OR_URL_RE = /^(?:https?:\/\/\S+|\/[^\s]+|\.{1,2}\/[^\s]+|[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)$/;
const FENCED_CODE_RE = /```[\s\S]*?```/g;
const INLINE_CODE_RE = /`[^`\n]+`/g;
const ISSUE_ID_RE = /\b[A-Z]{2,10}-\d+\b/g;

function isNonTranslatableName(name: string): boolean {
  return NON_TRANSLATABLE_NAMES.has(name.toLowerCase()) || NON_TRANSLATABLE_SUFFIX_RE.test(name);
}

function isNonTranslatableValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (IDENTIFIER_OR_CODE_RE.test(trimmed) && !/\s/.test(trimmed)) return true;
  if (PATH_OR_URL_RE.test(trimmed)) return true;
  return false;
}

function resolveAllowedFields(
  schemaAllowed?: readonly string[],
  policyAllowed?: readonly string[],
): readonly string[] | undefined {
  if (schemaAllowed && policyAllowed) return schemaAllowed.filter((f) => policyAllowed.includes(f));
  return schemaAllowed ?? policyAllowed;
}

function isAllowedByPolicy(name: string, schemaAllowed?: readonly string[], policy?: FieldPolicy): boolean {
  if (policy?.skipFields?.includes(name)) return false;
  const allowed = resolveAllowedFields(schemaAllowed, policy?.translatableFields);
  return allowed ? allowed.includes(name) : false;
}

export function isTranslatableField(
  name: string,
  value: unknown,
  schemaAllowed?: readonly string[],
  policy?: FieldPolicy,
): value is string {
  if (typeof value !== "string") return false;
  if (!isAllowedByPolicy(name, schemaAllowed, policy)) return false;
  return !isNonTranslatableName(name) && !isNonTranslatableValue(value);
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
