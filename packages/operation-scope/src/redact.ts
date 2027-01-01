import type { SafeJson } from "@madarch/contract-audit";

type AuditValue = string | number | boolean | null | undefined | readonly AuditValue[] | { readonly [key: string]: AuditValue };
type AuditRecord = Readonly<Record<string, AuditValue>>;
import { readOperationDiagnosticCode, readOperationErrorCode } from "@madarch/contract-operations";
const SK = /password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer|grant/i;
const RESPONSE_SECRET_KEY =
  /^(?:password|passwd|secret|client[_-]?secret|authorization|api[_-]?key|cookie|set[_-]?cookie|credential|private[_-]?key|token|access[_-]?token|refresh[_-]?token|id[_-]?token|bearer(?:[_-]?token)?)$/i;
const AUTH_CODE_KEY =
  /^(?:code|pairing[_-]?code|user[_-]?code|device[_-]?code|auth(?:orization)?[_-]?code|one[_-]?time[_-]?code|otp|code[_-]?(?:challenge|verifier))$/i;
const TOKEN_COUNT = /^(?:total|input|output|max|protected)Tokens$/i;
const SV =
  /(?:Bearer\s+\S{8,}|Basic\s+\S{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/gi;
const KV =
  /(["']?(?:password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;]+)/gi;
const RESPONSE_KV =
  /(?<![A-Za-z0-9_-])(["']?(?:password|passwd|secret|client[_-]?secret|authorization|api[_-]?key|cookie|set[_-]?cookie|credential|private[_-]?key|token|access[_-]?token|refresh[_-]?token|id[_-]?token|bearer(?:[_-]?token)?)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;]+)/gi;
export const DEFAULT_RECEIPT_RESPONSE_MAX_BYTES = 256 * 1024;
type KeyMatcher = (k: string) => boolean;
type RedactCtx = { seen: WeakSet<object>; matchKey: KeyMatcher; exactResponse: boolean; changed: boolean };
const isSecretKey: KeyMatcher = (k) => SK.test(k) && !TOKEN_COUNT.test(k);
const responseKeyMatcher =
  (isAuthOp: boolean): KeyMatcher =>
  (k) =>
    RESPONSE_SECRET_KEY.test(k) || (isAuthOp && AUTH_CODE_KEY.test(k));
const sanitizeNullChar = (v: string, ctx: RedactCtx): string => {
  if (!ctx.exactResponse || !v.includes("\0")) return v;
  ctx.changed = true;
  return v.replaceAll("\0", "\\u0000");
};
function redactPlainString(v: string, ctx: RedactCtx): string {
  const safe = sanitizeNullChar(v, ctx);
  const out = safe.replace(SV, "[REDACTED]").replace(ctx.exactResponse ? RESPONSE_KV : KV, "$1[REDACTED]");
  if (out !== safe) ctx.changed = true;
  return out;
}
function detectJsonIndent(v: string): number | undefined {
  if (!v.includes("\n")) return undefined;
  const match = /\n([ \t]+)"/.exec(v);
  return match?.[1] ? match[1].length : 2;
}
function safeJsonString(v: string, parsed: AuditValue, ctx: RedactCtx): SafeJson {
  const inner: RedactCtx = { ...ctx, changed: false };
  const sanitized = toSafeJson(parsed, inner);
  if (inner.changed) ctx.changed = true;
  if (ctx.exactResponse && !inner.changed) return v;
  return JSON.stringify(sanitized, null, ctx.exactResponse ? detectJsonIndent(v) : undefined);
}
function isJsonContainer(t: string): boolean {
  return (t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"));
}
type RawJsonValue = { readonly rawJSON: string };
type JsonApiWithRaw = {
  parse: (
    text: string,
    reviver?: (key: string, value: AuditValue, context?: { source?: string }) => AuditValue,
  ) => AuditValue;
  rawJSON?: (text: string) => RawJsonValue;
  isRawJSON?: (value: AuditValue) => boolean;
};
const jsonApi = JSON as JsonApiWithRaw;
const isRawJsonValue = (v: AuditValue): boolean => typeof jsonApi.isRawJSON === "function" && jsonApi.isRawJSON(v);
const parseJsonPreservingNumbers = (text: string): AuditValue => {
  const rawJson = jsonApi.rawJSON;
  if (typeof rawJson !== "function") return JSON.parse(text) as AuditValue;
  return jsonApi.parse(text, (_k, v, ctx) =>
    typeof v === "number" && ctx?.source !== undefined ? rawJson(ctx.source) : v,
  );
};
function safeString(v: string, ctx: RedactCtx): SafeJson {
  const t = v.trim();
  if (isJsonContainer(t)) {
    try {
      return safeJsonString(v, parseJsonPreservingNumbers(t), ctx);
    } catch {
      // fall through to regex redaction
    }
  }
  return redactPlainString(v, ctx);
}
const safeObj = (v: object, ctx: RedactCtx): SafeJson => {
  if (ctx.seen.has(v)) return "[Circular]";
  ctx.seen.add(v);
  try {
    if (Array.isArray(v)) return (v as readonly AuditValue[]).map((i) => toSafeJson(i, ctx));
    const out: Record<string, SafeJson> = {};
    for (const [k, i] of Object.entries(v as AuditRecord)) {
      if (i === undefined) continue;
      const key = sanitizeNullChar(k, ctx);
      const safeVal = ctx.matchKey(k) ? "[REDACTED]" : toSafeJson(i, ctx);
      if (ctx.matchKey(k)) ctx.changed = true;
      Object.defineProperty(out, key, { value: safeVal, enumerable: true, writable: true, configurable: true });
    }
    return out;
  } finally {
    ctx.seen.delete(v);
  }
};
const safeNum = (v: number): SafeJson => (Number.isFinite(v) ? v : null);
const safeScalar = (v: AuditValue): SafeJson => {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return safeNum(v);
  return v === null || v === undefined ? null : "[Unsupported]";
};
function toSafeJson(
  v: AuditValue,
  ctx: RedactCtx = { seen: new WeakSet(), matchKey: isSecretKey, exactResponse: false, changed: false },
): SafeJson {
  if (typeof v === "string") return safeString(v, ctx);
  if (isRawJsonValue(v)) return v as SafeJson;
  return v && typeof v === "object" ? safeObj(v, ctx) : safeScalar(v);
}
export const digestAuditValue = async (v: unknown): Promise<string> => {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(toSafeJson(v as AuditValue))),
  );
  return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, "0")).join("");
};
export const redactAuditValue = (value: AuditValue): SafeJson => toSafeJson(value);

const SECRET_PATH =
  /(?:[A-Za-z]:\\|\/)?(?:[A-Za-z0-9._-]+[\\/])*(?:\.ssh|\.aws|\.gnupg|\.kube|openbao|vault|secrets?|\.netrc|\.git-credentials|\.npmrc|id_rsa|id_ed25519|auth\.json|credentials\.json|\.env(?:\.[A-Za-z0-9_-]+)?|[A-Za-z0-9._-]+\.(?:pem|key|p12|pfx))(?:[\\/][A-Za-z0-9._-]+)*/gi;
const PEM_PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi;
const URL_CREDENTIALS = /([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]+)(@)/gi;
const FINE_GRAINED_PAT = /github_pat_[A-Za-z0-9_]{16,}/gi;

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code !== 0x7f)) out += value.charAt(i);
  }
  return out;
}

export function safeErrorCode(error: unknown): string | undefined {
  return readOperationErrorCode(error) ?? readOperationDiagnosticCode(error);
}

function extractErrorText(error: unknown): string | undefined {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : undefined;
}

function redactErrorText(raw: string): string {
  const withoutBlocks = stripControlChars(raw)
    .replace(PEM_PRIVATE_KEY, "[REDACTED_KEY]")
    .replace(URL_CREDENTIALS, "$1[REDACTED]$3")
    .replace(FINE_GRAINED_PAT, "[REDACTED]");
  const redacted = redactAuditValue(withoutBlocks);
  const text = typeof redacted === "string" ? redacted : withoutBlocks;
  return text.replace(SECRET_PATH, "[REDACTED_PATH]").replace(/\s+/g, " ").trim();
}

export function sanitizeErrorMessage(error: unknown, maxLength = 500): string | undefined {
  const raw = extractErrorText(error);
  if (!raw || maxLength <= 0) return undefined;
  const cleaned = redactErrorText(raw);
  if (!cleaned) return undefined;
  return cleaned.length > maxLength ? `${cleaned.slice(0, Math.max(0, maxLength - 1))}…` : cleaned;
}
const UTF8_ENC = new TextEncoder();
const UTF8_DEC = new TextDecoder("utf-8", { fatal: false });
export function redactResponseValue(
  value: unknown,
  operation = "",
  maxBytes = DEFAULT_RECEIPT_RESPONSE_MAX_BYTES,
): { readonly body: SafeJson; readonly truncated?: true; readonly originalBytes?: number } {
  const ctx: RedactCtx = {
    seen: new WeakSet(),
    matchKey: responseKeyMatcher(operation.startsWith("auth.")),
    exactResponse: true,
    changed: false,
  };
  const body = toSafeJson(value as AuditValue, ctx);
  const encoded = UTF8_ENC.encode(JSON.stringify(body));
  if (encoded.byteLength <= maxBytes) return { body };
  const limit = Math.max(0, maxBytes);
  const preview = UTF8_DEC.decode(encoded.subarray(0, limit)).replace(/\uFFFD+$/, "");
  return { body: preview, truncated: true, originalBytes: encoded.byteLength };
}
