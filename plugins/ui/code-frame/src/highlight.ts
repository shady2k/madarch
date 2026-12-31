import type { UiSyntaxTokenKind } from "@madarch/contract-ui";
import { createHighlighterCoreSync, type HighlighterCore, type ThemedToken } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import bash from "shiki/langs/bash.mjs";
import css from "shiki/langs/css.mjs";
import go from "shiki/langs/go.mjs";
import javascript from "shiki/langs/javascript.mjs";
import json from "shiki/langs/json.mjs";
import jsx from "shiki/langs/jsx.mjs";
import markdown from "shiki/langs/markdown.mjs";
import python from "shiki/langs/python.mjs";
import rust from "shiki/langs/rust.mjs";
import sql from "shiki/langs/sql.mjs";
import tsx from "shiki/langs/tsx.mjs";
import typescript from "shiki/langs/typescript.mjs";
import yaml from "shiki/langs/yaml.mjs";
import darkPlus from "shiki/themes/dark-plus.mjs";

export const MAX_HIGHLIGHT_LINES = 500;
export const MAX_HIGHLIGHT_LINE_LENGTH = 2000;

export interface HighlightToken {
  readonly kind: UiSyntaxTokenKind;
  readonly text: string;
  readonly fontStyle: number;
}

const LANG_ALIASES: Readonly<Record<string, string>> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  typescript: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  javascript: "javascript",
  jsx: "jsx",
  json: "json",
  jsonc: "json",
  sql: "sql",
  py: "python",
  python: "python",
  go: "go",
  golang: "go",
  rs: "rust",
  rust: "rust",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  shell: "bash",
  yml: "yaml",
  yaml: "yaml",
  css: "css",
  md: "markdown",
  markdown: "markdown",
};

const THEME_NAME = "dark-plus";

let highlighterInstance: HighlighterCore | null = null;

function getHighlighter(): HighlighterCore {
  if (highlighterInstance) return highlighterInstance;
  highlighterInstance = createHighlighterCoreSync({
    themes: [darkPlus],
    langs: [typescript, tsx, javascript, jsx, json, sql, python, go, rust, bash, yaml, css, markdown],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
  return highlighterInstance;
}

export function normalizeLanguage(language: string | undefined): string | undefined {
  if (!language) return undefined;
  const key = language.trim().toLowerCase();
  if (key in LANG_ALIASES) return LANG_ALIASES[key];
  if (key.includes("json")) return "json";
  return undefined;
}

const KEYWORD_PREFIXES = ["keyword", "storage", "support.type.property-name.json", "constant.language"];

function kindFromScope(scope: string): UiSyntaxTokenKind | undefined {
  if (scope.startsWith("comment") || scope.includes(".comment")) return "comment";
  if (scope.startsWith("string") || scope.includes(".string")) return "string";
  if (scope.startsWith("constant.numeric") || scope.includes(".numeric")) return "number";
  if (KEYWORD_PREFIXES.some((prefix) => scope.startsWith(prefix))) return "keyword";
  return undefined;
}

function kindFromScopes(scopes: readonly string[]): UiSyntaxTokenKind {
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    const kind = kindFromScope(scopes[i] ?? "");
    if (kind) return kind;
  }
  return "plain";
}

function mapToken(token: ThemedToken): HighlightToken {
  const scopes = token.explanation?.[0]?.scopes.map((item) => item.scopeName) ?? [];
  return {
    kind: kindFromScopes(scopes),
    text: token.content,
    fontStyle: token.fontStyle ?? 0,
  };
}

function plainLine(text: string): readonly HighlightToken[] {
  return [{ kind: "plain", text, fontStyle: 0 }];
}

function isHighlightable(text: string | undefined): text is string {
  return text !== undefined && text.length > 0 && text.length <= MAX_HIGHLIGHT_LINE_LENGTH;
}

function buildSample(lines: readonly (string | undefined)[], limit: number) {
  const sample: string[] = [];
  let hasHighlightable = false;
  for (let i = 0; i < limit; i += 1) {
    const text = lines[i];
    const ok = isHighlightable(text);
    sample.push(ok ? text : "");
    if (ok) hasHighlightable = true;
  }
  return { sample, hasHighlightable };
}

function applyTokens(
  output: (readonly HighlightToken[] | undefined)[],
  lines: readonly (string | undefined)[],
  tokensList: readonly (readonly ThemedToken[])[],
  limit: number,
) {
  for (let i = 0; i < limit; i += 1) {
    const tokens = tokensList[i];
    if (isHighlightable(lines[i]) && tokens) output[i] = tokens.map(mapToken);
  }
}

export function highlightLines(
  lines: readonly (string | undefined)[],
  language: string | undefined,
): readonly (readonly HighlightToken[] | undefined)[] {
  const output = lines.map((line) => (line === undefined ? undefined : plainLine(line)));
  const lang = normalizeLanguage(language);
  if (!lang || lines.length === 0) return output;
  const limit = Math.min(lines.length, MAX_HIGHLIGHT_LINES);
  const { sample, hasHighlightable } = buildSample(lines, limit);
  if (!hasHighlightable) return output;
  try {
    const result = getHighlighter().codeToTokens(sample.join("\n"), {
      lang,
      theme: THEME_NAME,
      includeExplanation: "scopeName",
    });
    applyTokens(output, lines, result.tokens, limit);
  } catch {
    return output;
  }
  return output;
}
