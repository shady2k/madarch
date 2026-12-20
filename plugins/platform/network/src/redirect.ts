import { NetworkError, type NetworkMethod, type NetworkRequest } from "@madarch/contract-network";
import {
  DEFAULT_MAX_REDIRECTS,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_MAX_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  normalizePositiveInt,
  type NetworkGatewayOptions,
} from "./policy.ts";

export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const GET_REWRITE_METHODS = new Set<NetworkMethod>(["POST", "PUT", "PATCH"]);
const SENSITIVE_HEADERS = new Set([
  "authorization",
  "cookie",
  "proxy-authorization",
  "x-madarch-signature",
  "x-hub-signature-256",
  "x-webhook-signature",
]);

export interface RequestLimits {
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly maxRedirects: number;
}

export interface HopState {
  url: string;
  method: NetworkMethod;
  headers: Record<string, string>;
  body: Uint8Array | undefined;
  redirects: number;
}

export function resolveLimits(req: NetworkRequest, options: NetworkGatewayOptions): RequestLimits {
  const maxTimeout = options.maxTimeoutMs ?? DEFAULT_MAX_TIMEOUT_MS;
  const maxResponse = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const reqRedirects = req.maxRedirects;
  return {
    timeoutMs: normalizePositiveInt(req.timeoutMs, options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS, maxTimeout),
    maxResponseBytes: normalizePositiveInt(req.maxResponseBytes, maxResponse, maxResponse),
    maxRedirects:
      reqRedirects === undefined ? maxRedirects : Math.min(Math.max(0, Math.floor(reqRedirects)), maxRedirects),
  };
}

function shouldSwitchToGet(status: number, method: NetworkMethod): boolean {
  if (status === 303) return method !== "GET" && method !== "HEAD";
  if (status === 301 || status === 302) return GET_REWRITE_METHODS.has(method);
  return false;
}

export function nextRedirectHop(state: HopState, currentUrl: URL, status: number, location: string): HopState {
  let nextUrl: URL;
  try {
    nextUrl = new URL(location, currentUrl);
  } catch (err) {
    throw new NetworkError("INVALID_URL", "Invalid redirect location", { cause: err });
  }
  const headers: Record<string, string> = { ...state.headers };
  if (nextUrl.origin !== currentUrl.origin) {
    for (const key of SENSITIVE_HEADERS) Reflect.deleteProperty(headers, key);
  }
  const switchToGet = shouldSwitchToGet(status, state.method);
  if (switchToGet) Reflect.deleteProperty(headers, "content-type");
  return {
    url: nextUrl.toString(),
    method: switchToGet ? "GET" : state.method,
    headers,
    body: switchToGet ? undefined : state.body,
    redirects: state.redirects + 1,
  };
}
