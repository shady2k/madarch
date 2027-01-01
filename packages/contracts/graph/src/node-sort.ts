/**
 * Deterministic natural sort contract shared by memory and PostgreSQL node paging.
 *
 * Rules:
 * - Normalize values:
 *   - strings as-is;
 *   - finite numbers as canonical plain decimal strings without scientific notation or
 *     trailing fractional zeros (`1e-7` -> `"0.0000001"`, `1e21` -> `"1000000000000000000000"`,
 *     `1.0` -> `"1"`, `-0` -> `"0"`), matching PostgreSQL `trim_scale(numeric)::text`;
 *   - booleans as `"true"` / `"false"`;
 *   - null/undefined/objects/arrays/non-finite numbers as `""`.
 * - Fold case deterministically using the explicit ASCII + Cyrillic map
 *   (`NODE_SORT_CASE_FOLD_FROM` -> `NODE_SORT_CASE_FOLD_TO`) before tokenization,
 *   never relying on database `LC_CTYPE` or JS locale rules.
 * - Tokenize using `([0-9]+)|([^0-9]+)` (ASCII digits vs non-digits).
 *   An empty normalized string yields no tokens and sorts first for ASC (NULLS FIRST)
 *   and last for DESC (NULLS LAST).
 * - Token order:
 *   1. Token kind: digit (0) before text (1), so "2" < "A".
 *   2. Digit tokens: strip leading '0's; compare stripped length, then code-point order
 *      (exact arbitrary-precision numeric order; "00" == "0", "02" == "2").
 *   3. Text tokens: Unicode code-point order (identical to UTF-8 byte order / PG COLLATE "C").
 * - Tie-breaker: justification ID in ascending UTF-8 byte order (PG COLLATE "C" ASC),
 *   regardless of sort direction.
 */

export const NODE_SORT_TOKEN_PATTERN = "([0-9]+)|([^0-9]+)";
export const NODE_SORT_DIGIT_KIND = 0;
export const NODE_SORT_TEXT_KIND = 1;
export const NODE_SORT_CASE_FOLD_FROM = "ABCDEFGHIJKLMNOPQRSTUVWXYZАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ";
export const NODE_SORT_CASE_FOLD_TO = "abcdefghijklmnopqrstuvwxyzабвгдеёжзийклмнопрстуфхцчшщъыьэюя";

const TOKEN_RE = new RegExp(NODE_SORT_TOKEN_PATTERN, "g");
const CASE_FOLD_MAP = new Map<string, string>(
  Array.from(NODE_SORT_CASE_FOLD_FROM, (ch, idx) => [ch, NODE_SORT_CASE_FOLD_TO[idx] ?? ch]),
);

type SortToken =
  | { readonly kind: typeof NODE_SORT_DIGIT_KIND; readonly numLen: number; readonly num: string }
  | { readonly kind: typeof NODE_SORT_TEXT_KIND; readonly text: string };

function expandScientific(raw: string): string {
  const expIdx = raw.search(/[eE]/);
  if (expIdx === -1) return raw;
  const sign = raw.startsWith("-") ? "-" : "";
  const mantissa = raw.slice(sign.length, expIdx);
  const exp = Number(raw.slice(expIdx + 1));
  const [intPart = "", fracPart = ""] = mantissa.split(".");
  const digits = intPart + fracPart;
  const pos = intPart.length + exp;
  if (pos <= 0) return `${sign}0.${"0".repeat(-pos)}${digits}`;
  if (pos >= digits.length) return `${sign}${digits}${"0".repeat(pos - digits.length)}`;
  return `${sign}${digits.slice(0, pos)}.${digits.slice(pos)}`;
}

function formatDecimalNumber(value: number): string {
  if (!Number.isFinite(value)) return "";
  if (value === 0) return "0";
  return expandScientific(String(value));
}

export function foldNodeSortCase(text: string): string {
  let out = "";
  for (const ch of text) out += CASE_FOLD_MAP.get(ch) ?? ch;
  return out;
}

export function toNodeSortString(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return formatDecimalNumber(value);
  if (typeof value === "boolean") return String(value);
  return "";
}

function nextCodePoint(text: string, index: number): readonly [number, number] | undefined {
  const cp = text.codePointAt(index);
  return cp === undefined ? undefined : [cp, index + (cp > 0xffff ? 2 : 1)];
}

/**
 * Compares two strings by Unicode code-point order, which is identical to
 * UTF-8 byte order and PostgreSQL `COLLATE "C"` for all valid Unicode strings.
 */
export function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  for (;;) {
    const left = nextCodePoint(a, i);
    const right = nextCodePoint(b, j);
    if (!left || !right) return left ? 1 : right ? -1 : 0;
    if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
    i = left[1];
    j = right[1];
  }
}

function tokenize(value: unknown): SortToken[] {
  const normalized = foldNodeSortCase(toNodeSortString(value));
  if (!normalized) return [];
  const tokens: SortToken[] = [];
  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(normalized)) !== null) {
    const digits = match[1];
    if (digits !== undefined) {
      const stripped = digits.replace(/^0+/, "");
      tokens.push({ kind: NODE_SORT_DIGIT_KIND, numLen: stripped.length, num: stripped });
    } else {
      tokens.push({ kind: NODE_SORT_TEXT_KIND, text: match[2] ?? "" });
    }
  }
  return tokens;
}

function compareToken(a: SortToken, b: SortToken): number {
  if (a.kind !== b.kind) return a.kind - b.kind;
  if (a.kind === NODE_SORT_DIGIT_KIND && b.kind === NODE_SORT_DIGIT_KIND) {
    if (a.numLen !== b.numLen) return a.numLen < b.numLen ? -1 : 1;
    return compareCodePoints(a.num, b.num);
  }
  if (a.kind === NODE_SORT_TEXT_KIND && b.kind === NODE_SORT_TEXT_KIND) {
    return compareCodePoints(a.text, b.text);
  }
  return 0;
}

export function compareNodeSortValue(a: unknown, b: unknown): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  const len = Math.min(ta.length, tb.length);
  for (let i = 0; i < len; i++) {
    const left = ta[i];
    const right = tb[i];
    if (left === undefined || right === undefined) break;
    const cmp = compareToken(left, right);
    if (cmp !== 0) return cmp;
  }
  return ta.length < tb.length ? -1 : ta.length > tb.length ? 1 : 0;
}

export function compareNodeSortTieBreaker(aId: unknown, bId: unknown): number {
  return compareCodePoints(toNodeSortString(aId), toNodeSortString(bId));
}
