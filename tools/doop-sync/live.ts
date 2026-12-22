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
const ALLOWED_CT_RE = /^(?:text\/css|text\/plain)(?:\s*;|$)/i;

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

function resolveDarkValue(
  rawDark: string | undefined,
  effectiveDarkMap: ReadonlyMap<string, string>,
  name: string,
): string | undefined {
  if (rawDark === undefined) return undefined;
  assertValidTokenEntry(name, rawDark);
  const resolved = resolveAliases(rawDark, effectiveDarkMap);
  if (resolved !== rawDark) assertValidTokenEntry(name, resolved);
  return resolved;
}

export function parseTokensCssToSnapshotTokens(css: string): SnapshotToken[] {
  const parsed = parseTokensCss(css);
  assertConsistentDarkBlocks(parsed);
  const lightMap = parsed.effectiveLightMap;
  const darkOverrides = new Map<string, string>([...parsed.darkMediaMap, ...parsed.darkSelectorMap]);
  const effectiveDarkMap = new Map<string, string>([...parsed.lightBaseMap, ...darkOverrides]);
  const names = [...new Set([...lightMap.keys(), ...darkOverrides.keys()])].sort();
  return names.map((name) => {
    const light = lightMap.get(name);
    if (light !== undefined) assertValidTokenEntry(name, light);
    const dark = resolveDarkValue(darkOverrides.get(name), effectiveDarkMap, name);
    return { name, light, dark };
  });
}

const oversizedError = (): Error => new Error(`Live tokens response exceeds ${String(MAX_RESPONSE_BYTES)} bytes`);

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function readStreamBounded(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel("response too large").catch(() => undefined);
        throw oversizedError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return concatChunks(chunks, total);
}

async function readBoundedText(response: Response): Promise<string> {
  const declared = response.headers.get("content-length")?.trim() ?? null;
  if (declared !== null && /^\d+$/.test(declared) && Number.parseInt(declared, 10) > MAX_RESPONSE_BYTES) {
    throw oversizedError();
  }
  if (response.body === null) return "";
  const bytes = await readStreamBounded(response.body);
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
  if (!ALLOWED_CT_RE.test(contentType)) {
    throw new Error(`Unexpected Content-Type "${contentType || "<missing>"}" from Doop tokens endpoint`);
  }
  return readBoundedText(response);
}

export async function fetchLiveTokensSnapshot(opts: FetchLiveOptions): Promise<DoopSnapshot> {
  const canvasId = assertSafeCanvasId(opts.canvasId);
  const tokens = parseTokensCssToSnapshotTokens(await fetchLiveTokensCss(opts));
  return { canvasId, tokens, components: [] };
}
