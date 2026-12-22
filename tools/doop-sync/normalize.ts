import { validateCssDeclarationValue } from "./css-lex.ts";

export type RgbaColor = {
  r: number;
  g: number;
  b: number;
  a8: number;
};

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NUM = "(\\d+(?:\\.\\d+)?)";
const RGB_COMMA_RE = new RegExp(
  `^rgba?\\(\\s*${NUM}\\s*,\\s*${NUM}\\s*,\\s*${NUM}(?:\\s*,\\s*${NUM}(%?))?\\s*\\)$`,
  "i",
);
const RGB_SPACE_RE = new RegExp(`^rgba?\\(\\s*${NUM}\\s+${NUM}\\s+${NUM}(?:\\s*\\/\\s*${NUM}(%?))?\\s*\\)$`, "i");
const VAR_RE = /var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^()]+))?\s*\)/g;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const hex2 = (value: number): string => clamp(Math.round(value), 0, 255).toString(16).padStart(2, "0");

function parseHexByte(chars: string): number {
  return Number.parseInt(chars.length === 1 ? chars + chars : chars, 16);
}

function parseHex(value: string): RgbaColor | null {
  const match = HEX_RE.exec(value);
  const digits = match?.[1];
  if (!digits) return null;
  const step = digits.length === 3 || digits.length === 4 ? 1 : 2;
  const r = parseHexByte(digits.slice(0, step));
  const g = parseHexByte(digits.slice(step, step * 2));
  const b = parseHexByte(digits.slice(step * 2, step * 3));
  const alphaHex = digits.slice(step * 3, step * 4);
  const a8 = alphaHex.length > 0 ? parseHexByte(alphaHex) : 255;
  return { r, g, b, a8 };
}

function parseAlpha(raw: string | undefined, pct: string | undefined): number | null {
  if (raw === undefined) return 255;
  const num = Number.parseFloat(raw);
  if (Number.isNaN(num)) return null;
  const unit = pct === "%" ? num / 100 : num;
  return clamp(Math.round(unit * 255), 0, 255);
}

function parseChannel(raw: string | undefined): number | null {
  const num = Number.parseFloat(raw ?? "");
  return Number.isNaN(num) ? null : clamp(Math.round(num), 0, 255);
}

function parseRgbFunction(value: string): RgbaColor | null {
  const match = RGB_COMMA_RE.exec(value) ?? RGB_SPACE_RE.exec(value);
  if (!match) return null;
  const r = parseChannel(match[1]);
  const g = parseChannel(match[2]);
  const b = parseChannel(match[3]);
  const a8 = parseAlpha(match[4], match[5]);
  return r === null || g === null || b === null || a8 === null ? null : { r, g, b, a8 };
}

export function parseColor(value: string): RgbaColor | null {
  const trimmed = value.trim();
  return parseHex(trimmed) ?? parseRgbFunction(trimmed);
}

function formatCanonicalColor(color: RgbaColor): string {
  const base = `#${hex2(color.r)}${hex2(color.g)}${hex2(color.b)}`;
  return color.a8 === 255 ? base : `${base}${hex2(color.a8)}`;
}

export function formatRgba(color: RgbaColor): string {
  const alpha = Number((color.a8 / 255).toFixed(3));
  return `rgba(${String(color.r)}, ${String(color.g)}, ${String(color.b)}, ${String(alpha)})`;
}

export function resolveReplacementValue(existingCss: string, doopValue: string): { value: string } | { error: string } {
  const trimmed = doopValue.trim();
  const syntaxError = validateCssDeclarationValue(trimmed);
  if (syntaxError !== null) return { error: syntaxError };
  const parsed = parseColor(trimmed);
  if (parsed) {
    if (/^rgba?\(/i.test(existingCss.trim()) && parsed.a8 < 255) return { value: formatRgba(parsed) };
    return { value: HEX_RE.test(trimmed) ? trimmed.toLowerCase() : formatCanonicalColor(parsed) };
  }
  if (parseColor(existingCss) !== null) return { error: `unsupported non-color value "${trimmed}" for color token` };
  if (isAliasValue(trimmed)) return { error: `unresolved alias "${trimmed}" in snapshot value` };
  return { value: trimmed };
}

function replaceVarMatches(value: string, lookup: ReadonlyMap<string, string>, seen: ReadonlySet<string>): string {
  return value.replace(VAR_RE, (full, name: string, fallback: string | undefined) => {
    if (seen.has(name)) return full;
    const target = lookup.get(name);
    const nextSeen = new Set(seen);
    nextSeen.add(name);
    if (target !== undefined) return resolveAliases(target, lookup, nextSeen);
    return fallback !== undefined ? resolveAliases(fallback.trim(), lookup, nextSeen) : full;
  });
}

export function resolveAliases(
  value: string,
  lookup: ReadonlyMap<string, string>,
  seen: ReadonlySet<string> = new Set(),
): string {
  const trimmed = value.trim();
  if (!trimmed.includes("var(")) return trimmed;
  return replaceVarMatches(trimmed, lookup, seen);
}

function normalizeGenericValue(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s*\/\s*/g, " / ")
    .replace(/([a-z-]+)\(/gi, (_, fn: string) => `${fn.toLowerCase()}(`);
}

export function normalizeTokenValue(value: string): string {
  const color = parseColor(value);
  if (color) return formatCanonicalColor(color);
  return normalizeGenericValue(value);
}

export function isAliasValue(value: string): boolean {
  return value.includes("var(");
}
