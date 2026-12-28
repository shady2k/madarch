import type { UiSyntaxTokenKind } from "@madarch/contract-ui";

export type TokenPart = { readonly kind: UiSyntaxTokenKind; readonly text: string };

export const MAX_HIGHLIGHT_LINES = 500;
export const MAX_HIGHLIGHT_LINE_LENGTH = 2000;

const JSON_TOKEN = /("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;

const LANG_ALIASES: Readonly<Record<string, string>> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  typescriptreact: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  javascriptreact: "javascript",
  py: "python",
  sh: "bash",
  zsh: "bash",
  shell: "bash",
  rs: "rust",
  yml: "yaml",
  md: "markdown",
};

function normalizeLanguage(language?: string): string {
  const raw = (language ?? "").trim().toLowerCase();
  if (raw.includes("json")) return "json";
  return LANG_ALIASES[raw] ?? raw;
}

const TS_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "of",
  "readonly",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
]);

const PY_KEYWORDS = new Set([
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "False",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "None",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "True",
  "try",
  "while",
  "with",
  "yield",
]);

const SQL_KEYWORDS = new Set([
  "add",
  "all",
  "alter",
  "and",
  "as",
  "asc",
  "begin",
  "by",
  "cascade",
  "case",
  "check",
  "column",
  "commit",
  "constraint",
  "create",
  "default",
  "delete",
  "desc",
  "distinct",
  "drop",
  "else",
  "end",
  "exists",
  "false",
  "foreign",
  "from",
  "group",
  "having",
  "if",
  "in",
  "index",
  "inner",
  "insert",
  "into",
  "is",
  "join",
  "key",
  "left",
  "limit",
  "not",
  "null",
  "offset",
  "on",
  "or",
  "order",
  "outer",
  "primary",
  "references",
  "return",
  "returning",
  "right",
  "select",
  "set",
  "table",
  "then",
  "true",
  "union",
  "unique",
  "update",
  "values",
  "view",
  "when",
  "where",
  "with",
]);

const GO_KEYWORDS = new Set([
  "break",
  "case",
  "chan",
  "const",
  "continue",
  "default",
  "defer",
  "else",
  "false",
  "for",
  "func",
  "go",
  "if",
  "import",
  "interface",
  "map",
  "nil",
  "package",
  "range",
  "return",
  "select",
  "struct",
  "switch",
  "true",
  "type",
  "var",
]);

const RUST_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "const",
  "continue",
  "crate",
  "else",
  "enum",
  "extern",
  "false",
  "fn",
  "for",
  "if",
  "impl",
  "in",
  "let",
  "loop",
  "match",
  "mod",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "Self",
  "self",
  "static",
  "struct",
  "super",
  "trait",
  "true",
  "type",
  "unsafe",
  "use",
  "where",
  "while",
]);

const BASH_KEYWORDS = new Set([
  "case",
  "do",
  "done",
  "elif",
  "else",
  "esac",
  "export",
  "false",
  "fi",
  "for",
  "function",
  "if",
  "in",
  "local",
  "return",
  "set",
  "then",
  "true",
  "unset",
  "while",
]);

type LangSpec = {
  readonly lineComment?: string;
  readonly blockComment?: readonly [string, string];
  readonly keywords: ReadonlySet<string>;
  readonly caseInsensitive?: boolean;
  readonly backtickStrings?: boolean;
};

const SPECS: Readonly<Record<string, LangSpec>> = {
  typescript: { lineComment: "//", blockComment: ["/*", "*/"], keywords: TS_KEYWORDS, backtickStrings: true },
  javascript: { lineComment: "//", blockComment: ["/*", "*/"], keywords: TS_KEYWORDS, backtickStrings: true },
  go: { lineComment: "//", blockComment: ["/*", "*/"], keywords: GO_KEYWORDS, backtickStrings: true },
  rust: { lineComment: "//", blockComment: ["/*", "*/"], keywords: RUST_KEYWORDS },
  python: { lineComment: "#", keywords: PY_KEYWORDS },
  bash: { lineComment: "#", keywords: BASH_KEYWORDS },
  sql: { lineComment: "--", blockComment: ["/*", "*/"], keywords: SQL_KEYWORDS, caseInsensitive: true },
  css: { blockComment: ["/*", "*/"], keywords: new Set(["important", "from", "to", "media", "supports", "keyframes"]) },
  yaml: { lineComment: "#", keywords: new Set(["true", "false", "null"]) },
};

function push(parts: TokenPart[], kind: UiSyntaxTokenKind, text: string): void {
  if (!text) return;
  const last = parts[parts.length - 1];
  if (last && last.kind === kind) parts[parts.length - 1] = { kind, text: last.text + text };
  else parts.push({ kind, text });
}

function jsonParts(line: string): readonly TokenPart[] {
  const parts: TokenPart[] = [];
  let cursor = 0;
  JSON_TOKEN.lastIndex = 0;
  for (let match = JSON_TOKEN.exec(line); match; match = JSON_TOKEN.exec(line)) {
    if (match.index > cursor) push(parts, "plain", line.slice(cursor, match.index));
    const text = match[0];
    const kind: UiSyntaxTokenKind = match[1]
      ? /^\s*:/.test(line.slice(match.index + text.length))
        ? "keyword"
        : "string"
      : match[2]
        ? "number"
        : "keyword";
    push(parts, kind, text);
    cursor = match.index + text.length;
    if (match.index === JSON_TOKEN.lastIndex) JSON_TOKEN.lastIndex++;
  }
  if (cursor < line.length) push(parts, "plain", line.slice(cursor));
  return parts;
}

function markdownParts(line: string): readonly TokenPart[] {
  if (/^\s{0,3}#{1,6}\s/.test(line)) return [{ kind: "keyword", text: line }];
  if (/^\s*```/.test(line)) return [{ kind: "comment", text: line }];
  const parts: TokenPart[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      const end = line.indexOf("`", i + 1);
      if (end > i) {
        push(parts, "string", line.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }
    push(parts, "plain", line[i] ?? "");
    i += 1;
  }
  return parts;
}

function readQuoted(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return line.length;
}

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function readNumberEnd(line: string, start: number): number {
  let i = start;
  while (i < line.length && (isDigit(line[i] ?? "") || line[i] === "_" || line[i] === ".")) i += 1;
  return i;
}

type ScanStep = { readonly next: number; readonly block: boolean; readonly done?: boolean };

function readBlockComment(
  line: string,
  start: number,
  searchFrom: number,
  closeMark: string,
  parts: TokenPart[],
): ScanStep {
  const close = line.indexOf(closeMark, searchFrom);
  if (close < 0) {
    push(parts, "comment", line.slice(start));
    return { next: line.length, block: true, done: true };
  }
  const end = close + closeMark.length;
  push(parts, "comment", line.slice(start, end));
  return { next: end, block: false };
}

function consumeComment(line: string, i: number, spec: LangSpec, block: boolean, parts: TokenPart[]): ScanStep | null {
  const bc = spec.blockComment;
  if (block && bc) return readBlockComment(line, i, i, bc[1], parts);
  if (spec.lineComment && line.startsWith(spec.lineComment, i)) {
    push(parts, "comment", line.slice(i));
    return { next: line.length, block: false, done: true };
  }
  if (bc && line.startsWith(bc[0], i)) return readBlockComment(line, i, i + bc[0].length, bc[1], parts);
  return null;
}

function isQuoteChar(ch: string, spec: LangSpec): boolean {
  return ch === '"' || ch === "'" || (spec.backtickStrings === true && ch === "`");
}

function readIdentOrKeyword(line: string, i: number, spec: LangSpec, parts: TokenPart[]): number {
  let end = i + 1;
  while (end < line.length && isIdentPart(line[end] ?? "")) end += 1;
  const word = line.slice(i, end);
  const lookup = spec.caseInsensitive ? word.toLowerCase() : word;
  push(parts, spec.keywords.has(lookup) ? "keyword" : "plain", word);
  return end;
}

function consumeAtom(line: string, i: number, spec: LangSpec, parts: TokenPart[]): number {
  const ch = line[i] ?? "";
  if (isQuoteChar(ch, spec)) {
    const end = readQuoted(line, i, ch);
    push(parts, "string", line.slice(i, end));
    return end;
  }
  if (isDigit(ch)) {
    const end = readNumberEnd(line, i);
    push(parts, "number", line.slice(i, end));
    return end;
  }
  if (isIdentStart(ch)) return readIdentOrKeyword(line, i, spec, parts);
  push(parts, "plain", ch);
  return i + 1;
}

function scanLine(
  line: string,
  spec: LangSpec,
  inBlockComment: boolean,
): { readonly parts: readonly TokenPart[]; readonly inBlockComment: boolean } {
  const parts: TokenPart[] = [];
  let i = 0;
  let block = inBlockComment;
  while (i < line.length) {
    const comment = consumeComment(line, i, spec, block, parts);
    if (comment) {
      i = comment.next;
      block = comment.block;
      if (comment.done) break;
      continue;
    }
    i = consumeAtom(line, i, spec, parts);
  }
  return { parts, inBlockComment: block };
}

export function highlightCodeLines(
  lines: readonly string[],
  language?: string,
  limits?: { readonly maxLines?: number; readonly maxLineLength?: number },
): readonly (readonly TokenPart[] | null)[] {
  const maxLines = limits?.maxLines ?? MAX_HIGHLIGHT_LINES;
  const maxLen = limits?.maxLineLength ?? MAX_HIGHLIGHT_LINE_LENGTH;
  const lang = normalizeLanguage(language);
  const spec = SPECS[lang];
  let inBlock = false;
  return lines.map((line, index) => {
    if (index >= maxLines || line.length > maxLen) return null;
    if (lang === "json") return jsonParts(line);
    if (lang === "markdown") return markdownParts(line);
    if (!spec) return null;
    const result = scanLine(line, spec, inBlock);
    inBlock = result.inBlockComment;
    return result.parts;
  });
}
