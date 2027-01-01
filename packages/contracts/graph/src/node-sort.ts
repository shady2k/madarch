/**
 * Deterministic natural sort contract shared by memory and PostgreSQL node paging.
 *
 * Rules:
 * - Normalize values: strings as-is; numbers/booleans via decimal/boolean string;
 *   null/undefined/objects/arrays become "".
 * - Fold case with lower() before tokenization.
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

const TOKEN_RE = new RegExp(NODE_SORT_TOKEN_PATTERN, "g");

type SortToken =
  | { readonly kind: typeof NODE_SORT_DIGIT_KIND; readonly numLen: number; readonly num: string }
  | { readonly kind: typeof NODE_SORT_TEXT_KIND; readonly text: string };

export function toNodeSortString(value: unknown): string {
  return typeof value === "string"
    ? value
    : typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : "";
}

/**
 * Compares two strings by Unicode code-point order, which is identical to
 * UTF-8 byte order and PostgreSQL `COLLATE "C"` for all valid Unicode strings.
 */
function nextCodePoint(text: string, index: number): readonly [number, number] | undefined {
  const cp = text.codePointAt(index);
  return cp === undefined ? undefined : [cp, index + (cp > 0xffff ? 2 : 1)];
}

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
  const normalized = toNodeSortString(value).toLowerCase();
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
