import type { SafeJson } from "@madarch/contract-audit";
const SK = /password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer|grant/i;
const TOKEN_COUNT = /^(?:total|input|output|max|protected)Tokens$/i;
const SV =
  /(?:Bearer\s+\S{8,}|Basic\s+\S{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/gi;
const KV =
  /(["']?(?:password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s"',;]+)/gi;
const isSecretKey = (k: string): boolean => SK.test(k) && !TOKEN_COUNT.test(k);
function safeString(v: string, seen: WeakSet<object>): SafeJson {
  const t = v.trim();
  if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
    try {
      return JSON.stringify(toSafeJson(JSON.parse(t), seen));
    } catch {
      // fall through to regex redaction
    }
  }
  return v.replace(SV, "[REDACTED]").replace(KV, "$1[REDACTED]");
}
const safeObj = (v: object, seen: WeakSet<object>): SafeJson => {
  if (seen.has(v)) return "[Circular]";
  seen.add(v);
  if (Array.isArray(v)) return v.map((i) => toSafeJson(i, seen));
  const out: Record<string, SafeJson> = {};
  for (const [k, i] of Object.entries(v as Record<string, unknown>))
    if (i !== undefined) out[k] = isSecretKey(k) ? "[REDACTED]" : toSafeJson(i, seen);
  return out;
};
const safeNum = (v: number): SafeJson => (Number.isFinite(v) ? v : null);
const safeScalar = (v: unknown): SafeJson => {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return safeNum(v);
  return v === null || v === undefined ? null : "[Unsupported]";
};
function toSafeJson(v: unknown, seen = new WeakSet()): SafeJson {
  if (typeof v === "string") return safeString(v, seen);
  return v && typeof v === "object" ? safeObj(v, seen) : safeScalar(v);
}
export const digestAuditValue = async (v: unknown): Promise<string> => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(toSafeJson(v))));
  return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, "0")).join("");
};
export const redactAuditValue = (value: unknown): SafeJson => toSafeJson(value);
