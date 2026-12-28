import type { SafeJson } from "@madarch/contract-audit";
const SK = /password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer|grant/i;
const RESPONSE_SK = /password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer/i;
const AUTH_CODE_KEY =
  /^(?:code|pairing[_-]?code|user[_-]?code|device[_-]?code|auth(?:orization)?[_-]?code|one[_-]?time[_-]?code|otp|code[_-]?(?:challenge|verifier))$/i;
const TOKEN_COUNT = /^(?:total|input|output|max|protected)Tokens$/i;
const SV =
  /(?:Bearer\s+\S{8,}|Basic\s+\S{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/gi;
const KV =
  /(["']?(?:password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;]+)/gi;
export const DEFAULT_RECEIPT_RESPONSE_MAX_BYTES = 256 * 1024;
type KeyMatcher = (k: string) => boolean;
const isSecretKey: KeyMatcher = (k) => SK.test(k) && !TOKEN_COUNT.test(k);
const responseKeyMatcher =
  (isAuthOp: boolean): KeyMatcher =>
  (k) =>
    (RESPONSE_SK.test(k) && !TOKEN_COUNT.test(k)) || (isAuthOp && AUTH_CODE_KEY.test(k));
function safeString(v: string, seen: WeakSet<object>, matchKey: KeyMatcher): SafeJson {
  const t = v.trim();
  if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
    try {
      return JSON.stringify(toSafeJson(JSON.parse(t), seen, matchKey));
    } catch {
      // fall through to regex redaction
    }
  }
  return v.replace(SV, "[REDACTED]").replace(KV, "$1[REDACTED]");
}
const safeObj = (v: object, seen: WeakSet<object>, matchKey: KeyMatcher): SafeJson => {
  if (seen.has(v)) return "[Circular]";
  seen.add(v);
  if (Array.isArray(v)) return v.map((i) => toSafeJson(i, seen, matchKey));
  const out: Record<string, SafeJson> = {};
  for (const [k, i] of Object.entries(v as Record<string, unknown>))
    if (i !== undefined) out[k] = matchKey(k) ? "[REDACTED]" : toSafeJson(i, seen, matchKey);
  return out;
};
const safeNum = (v: number): SafeJson => (Number.isFinite(v) ? v : null);
const safeScalar = (v: unknown): SafeJson => {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return safeNum(v);
  return v === null || v === undefined ? null : "[Unsupported]";
};
function toSafeJson(v: unknown, seen = new WeakSet(), matchKey: KeyMatcher = isSecretKey): SafeJson {
  if (typeof v === "string") return safeString(v, seen, matchKey);
  return v && typeof v === "object" ? safeObj(v, seen, matchKey) : safeScalar(v);
}
export const digestAuditValue = async (v: unknown): Promise<string> => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(toSafeJson(v))));
  return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, "0")).join("");
};
export const redactAuditValue = (value: unknown): SafeJson => toSafeJson(value);
const UTF8_ENC = new TextEncoder();
const UTF8_DEC = new TextDecoder("utf-8", { fatal: false });
export function redactResponseValue(
  value: unknown,
  operation = "",
  maxBytes = DEFAULT_RECEIPT_RESPONSE_MAX_BYTES,
): { readonly body: SafeJson; readonly truncated?: true; readonly originalBytes?: number } {
  const body = toSafeJson(value, new WeakSet(), responseKeyMatcher(operation.startsWith("auth.")));
  const encoded = UTF8_ENC.encode(JSON.stringify(body));
  if (encoded.byteLength <= maxBytes) return { body };
  const limit = Math.max(0, maxBytes);
  const preview = UTF8_DEC.decode(encoded.subarray(0, limit)).replace(/\uFFFD+$/, "");
  return { body: preview, truncated: true, originalBytes: encoded.byteLength };
}
