import fs from "node:fs";
import path from "node:path";

const CANVAS_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WIN_DRIVE_RE = /^[a-zA-Z]:/;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const EXEC_EXTS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx", ".jsx"]);
const MAX_JSON_DEPTH = 16;

export const CUSTOM_PROP_RE = /^--[a-zA-Z0-9_-]+$/;

export type JsonPrimitive = string | number | boolean | null;
export type JsonObject = { readonly [key: string]: JsonValue | undefined };
export type JsonArray = readonly (JsonValue | undefined)[];
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;

const isAllowedWhitespace = (code: number): boolean => code === 0x09 || code === 0x0a || code === 0x0d;

export function hasControlChars(value: string, allowWhitespace = false): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (allowWhitespace && isAllowedWhitespace(code)) continue;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function assertNoControlChars(value: string, label: string, allowWhitespace = false): string {
  if (hasControlChars(value, allowWhitespace)) throw new Error(`Control character rejected in ${label}`);
  return value;
}

export function assertSafeCanvasId(canvasId: string): string {
  if (!CANVAS_ID_RE.test(canvasId)) throw new Error(`Unsafe canvasId "${canvasId}"`);
  return canvasId;
}

export function assertSafeBaseUrl(rawUrl: string): URL {
  assertNoControlChars(rawUrl, "url");
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid Doop base URL "${rawUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}" (only http/https allowed)`);
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new Error("Embedded credentials in Doop URL are forbidden");
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new Error("Doop base URL must not contain query or hash components");
  }
  return parsed;
}

export function assertSafeRelativePath(rawPath: string, label: string): string {
  assertNoControlChars(rawPath, label);
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) throw new Error(`Empty path in ${label}`);
  if (SCHEME_RE.test(trimmed) || WIN_DRIVE_RE.test(trimmed)) {
    throw new Error(`Unsafe path scheme or drive in ${label}: "${rawPath}"`);
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) {
    throw new Error(`Absolute path rejected in ${label}: "${rawPath}"`);
  }
  const normalized = trimmed.replaceAll("\\", "/");
  if (normalized.split("/").some((segment) => segment === "..")) {
    throw new Error(`Parent traversal rejected in ${label}: "${rawPath}"`);
  }
  return normalized;
}

function assertNoUnsafeKeys(value: JsonValue | undefined, label: string, depth: number): void {
  if (depth > MAX_JSON_DEPTH) throw new Error(`JSON nesting too deep in ${label}`);
  if (typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    const items = value as JsonArray;
    for (let i = 0; i < items.length; i += 1) assertNoUnsafeKeys(items[i], `${label}[${String(i)}]`, depth + 1);
    return;
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (UNSAFE_KEYS.has(key)) throw new Error(`Unsafe JSON key "${key}" in ${label}`);
    assertNoUnsafeKeys((value as JsonObject)[key], `${label}.${key}`, depth + 1);
  }
}

export function assertSafeJsonObject(value: JsonValue | undefined, label: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Invalid JSON object for ${label}`);
  }
  assertNoUnsafeKeys(value, label, 0);
  return value as JsonObject;
}

function assertSafeStringRevision(value: string, label: string): string {
  assertNoControlChars(value, label);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 128) throw new Error(`Invalid string revision for ${label}`);
  return trimmed;
}

export function assertSafeRevision(value: JsonValue | undefined, label: string): string | number | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid numeric revision for ${label}`);
    return value;
  }
  if (typeof value === "string") return assertSafeStringRevision(value, label);
  throw new Error(`Expected string, non-negative integer, or null for ${label}`);
}

export function assertSafePluginPath(rawPath: string): void {
  if (EXEC_EXTS.has(path.extname(rawPath).toLowerCase())) {
    throw new Error(`Refusing to read or execute script file: "${rawPath}"`);
  }
}

export function assertSafeToken(token: string | undefined): string | undefined {
  if (token === undefined) return undefined;
  const trimmed = token.trim();
  if (trimmed.length === 0) return undefined;
  assertNoControlChars(trimmed, "DOOP_TOKEN");
  return trimmed;
}

export function isPathWithinDir(baseDir: string, candidate: string): boolean {
  const realBase = fs.realpathSync(baseDir);
  const realTarget = fs.realpathSync(candidate);
  const rel = path.relative(realBase, realTarget);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}
