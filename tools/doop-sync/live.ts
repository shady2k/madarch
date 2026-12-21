import { validateCssDeclarationValue } from "./css-lex.ts";
import type { ParsedTokensCss } from "./css.ts";
import { parseTokensCss } from "./css.ts";
import { normalizeTokenValue, resolveAliases } from "./normalize.ts";
import { CUSTOM_PROP_RE, assertSafeBaseUrl, assertSafeCanvasId, assertSafeToken } from "./security.ts";
import type { DoopSnapshot, SnapshotToken } from "./types.ts";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 60_000;
const MIN_TIMEOUT_MS = 100;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const ALLOWED_CT_RE = /^(?:text\/css|text\/plain)(?:;|$)/i;

export type FetchLiveOptions = {
  baseUrl: string;
  canvasId: string;
  timeoutMs?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
  token?: string | undefined;
};

export function parseTimeoutMs(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_TIMEOUT_MS;
  if (!/^\d+$/.test(raw)) throw new Error(`Invalid --timeout-ms value "${raw}"`);
  const parsed = Number.parseInt(raw, 10);
  if (parsed < MIN_TIMEOUT_MS || parsed > MAX_TIMEOUT_MS) {
    throw new Error(`--timeout-ms must be between ${String(MIN_TIMEOUT_MS)} and ${String(MAX_TIMEOUT_MS)}`);
  }
  return parsed;
}

export function buildTokensUrl(baseUrl: string, canvasId: string): string {
  const parsed = assertSafeBaseUrl(baseUrl);
  const safeCanvas = assertSafeCanvasId(canvasId);
  const prefix = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `${prefix}/api/canvases/${encodeURIComponent(safeCanvas)}/tokens`;
  parsed.search = "format=css";
  return parsed.toString();
}

function assertValidTokenEntry(name: string, value: string): void {
  if (!CUSTOM_PROP_RE.test(name)) throw new Error(`Invalid CSS token name "${name}" in live response`);
  const err = validateCssDeclarationValue(value);
  if (err !== null) throw new Error(`Invalid CSS token value for "${name}": ${err}`);
}

function normalizeOptional(value: string | undefined, map: ReadonlyMap<string, string>): string | null {
  return value === undefined ? null : normalizeTokenValue(resolveAliases(value, map));
}

function assertConsistentDarkBlocks(parsed: ParsedTokensCss): void {
  if (!parsed.hasDarkMedia || !parsed.hasDarkSelector) return;
  const keys = [...new Set([...parsed.darkMediaMap.keys(), ...parsed.darkSelectorMap.keys()])].sort();
  for (const name of keys) {
    const mediaVal = parsed.effectiveDarkMediaMap.get(name);
    const selVal = parsed.effectiveDarkSelectorMap.get(name);
    const normMedia = normalizeOptional(mediaVal, parsed.effectiveDarkMediaMap);
    const normSel = normalizeOptional(selVal, parsed.effectiveDarkSelectorMap);
    if (normMedia !== normSel) {
      throw new Error(
        `Conflicting dark token "${name}" in live CSS: media=${mediaVal ?? "<missing>"} selector=${selVal ?? "<missing>"}`,
      );
    }
  }
}

export function parseTokensCssToSnapshotTokens(css: string): SnapshotToken[] {
  const parsed = parseTokensCss(css);
  assertConsistentDarkBlocks(parsed);
  const lightMap = parsed.effectiveLightMap;
  const darkMap = new Map<string, string>([...parsed.darkMediaMap, ...parsed.darkSelectorMap]);
  const names = [...new Set([...lightMap.keys(), ...darkMap.keys()])].sort();
  return names.map((name) => {
    const light = lightMap.get(name);
    const dark = darkMap.get(name);
    if (light !== undefined) assertValidTokenEntry(name, light);
    if (dark !== undefined) assertValidTokenEntry(name, dark);
    return { name, light, dark };
  });
}

async function readBoundedText(response: Response): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number.parseInt(declared, 10) > MAX_RESPONSE_BYTES) {
    throw new Error(`Live tokens response exceeds ${String(MAX_RESPONSE_BYTES)} bytes`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_RESPONSE_BYTES) {
    throw new Error(`Live tokens response exceeds ${String(MAX_RESPONSE_BYTES)} bytes`);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function buildRequestHeaders(rawToken: string | undefined): HeadersInit {
  const headers: Record<string, string> = { accept: "text/css, text/plain;q=0.9" };
  const token = assertSafeToken(rawToken);
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  return headers;
}

export async function fetchLiveTokensCss(opts: FetchLiveOptions): Promise<string> {
  const url = buildTokensUrl(opts.baseUrl, opts.canvasId);
  const fetchFn = opts.fetchImpl ?? fetch;
  const response = await fetchFn(url, {
    method: "GET",
    headers: buildRequestHeaders(opts.token),
    redirect: "error",
    signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Doop tokens request failed with HTTP ${String(response.status)}`);
  const contentType = response.headers.get("content-type")?.trim() ?? "";
  if (contentType.length > 0 && !ALLOWED_CT_RE.test(contentType)) {
    throw new Error(`Unexpected Content-Type "${contentType}" from Doop tokens endpoint`);
  }
  return readBoundedText(response);
}

export async function fetchLiveTokensSnapshot(opts: FetchLiveOptions): Promise<DoopSnapshot> {
  const canvasId = assertSafeCanvasId(opts.canvasId);
  const tokens = parseTokensCssToSnapshotTokens(await fetchLiveTokensCss(opts));
  return { canvasId, tokens, components: [] };
}
