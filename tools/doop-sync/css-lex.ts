export type NestDepth = { paren: number; bracket: number };

const isWs = (ch: string | undefined): boolean => ch !== undefined && /\s/.test(ch);

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function skipComment(css: string, start: number, limit: number = css.length): number {
  const end = css.indexOf("*/", start + 2);
  if (end === -1 || end + 2 > limit) throw new Error("Unclosed CSS comment");
  return end + 2;
}

export function skipString(css: string, start: number, limit: number = css.length): number {
  const quote = css[start];
  for (let i = start + 1; i < limit; i += 1) {
    if (css[i] === "\\") {
      if (i + 1 >= limit) throw new Error("Unclosed CSS string escape");
      i += 1;
    } else if (css[i] === quote) {
      return i + 1;
    }
  }
  throw new Error("Unclosed CSS string");
}

export function advanceTrivia(css: string, idx: number, limit: number = css.length): number {
  const ch = css[idx];
  if (ch === "/" && css[idx + 1] === "*") return skipComment(css, idx, limit);
  return ch === '"' || ch === "'" ? skipString(css, idx, limit) : -1;
}

export function stripLeadingTrivia(css: string, start: number, limit: number): number {
  let idx = start;
  while (idx < limit) {
    if (isWs(css[idx])) idx += 1;
    else if (css[idx] === "/" && css[idx + 1] === "*") idx = skipComment(css, idx, limit);
    else break;
  }
  return idx;
}

export function stripComments(css: string): string {
  let out = "";
  for (let i = 0; i < css.length; ) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      i = skipComment(css, i, css.length);
      out += " ";
    } else if (ch === '"' || ch === "'") {
      const next = skipString(css, i, css.length);
      out += css.slice(i, next);
      i = next;
    } else {
      out += ch ?? "";
      i += 1;
    }
  }
  return out;
}

export function trimValueRange(css: string, start: number, end: number): { start: number; end: number } {
  const valueStart = stripLeadingTrivia(css, start, end);
  let lastEnd = valueStart;
  for (let i = valueStart; i < end; ) {
    const ch = css[i];
    if (isWs(ch)) i += 1;
    else if (ch === "/" && css[i + 1] === "*") i = skipComment(css, i, end);
    else if (ch === '"' || ch === "'") {
      i = skipString(css, i, end);
      lastEnd = i;
    } else {
      i += 1;
      lastEnd = i;
    }
  }
  return { start: valueStart, end: lastEnd };
}

export function updateNest(ch: string | undefined, nest: NestDepth): boolean {
  if (ch === "(") nest.paren += 1;
  else if (ch === ")") nest.paren -= 1;
  else if (ch === "[") nest.bracket += 1;
  else if (ch === "]") nest.bracket -= 1;
  return nest.paren >= 0 && nest.bracket >= 0;
}

function isDisallowedValueChar(ch: string, nest: NestDepth): boolean {
  if (ch === "{" || ch === "}") return true;
  if (ch === ";" && nest.paren === 0 && nest.bracket === 0) return true;
  return !updateNest(ch, nest);
}

function scanValueSyntax(trimmed: string): string | null {
  const nest: NestDepth = { paren: 0, bracket: 0 };
  for (let i = 0; i < trimmed.length; ) {
    const next = advanceTrivia(trimmed, i, trimmed.length);
    if (next !== -1) {
      i = next;
      continue;
    }
    const ch = trimmed[i] ?? "";
    if (isDisallowedValueChar(ch, nest)) return `disallowed syntax "${ch}" in CSS value`;
    i += 1;
  }
  return nest.paren === 0 && nest.bracket === 0 ? null : "unbalanced parentheses or brackets in CSS value";
}

export function validateCssDeclarationValue(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "empty CSS value";
  if (hasControlChar(trimmed)) return "control character or newline in CSS value";
  try {
    return scanValueSyntax(trimmed);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
