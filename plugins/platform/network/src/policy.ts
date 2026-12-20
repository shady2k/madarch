import { lookup } from "node:dns";
import { isIP } from "node:net";
import { NetworkError, type NetworkMethod } from "@madarch/contract-network";
import { classifyBlockedIp, isBlockedHostname, stripHostBrackets } from "./ip.ts";

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export interface NetworkTransportRequest {
  readonly url: URL;
  readonly method: NetworkMethod;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
  readonly pinned: ResolvedAddress;
  readonly maxResponseBytes: number;
  readonly signal: AbortSignal;
}

export interface NetworkTransportResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export interface NetworkTransport {
  send(req: NetworkTransportRequest): Promise<NetworkTransportResponse>;
}

export interface NetworkGatewayOptions {
  readonly defaultTimeoutMs?: number;
  readonly maxTimeoutMs?: number;
  readonly maxRequestBytes?: number;
  readonly maxResponseBytes?: number;
  readonly maxRedirects?: number;
  readonly allowHttp?: boolean;
  readonly allowedHosts?: readonly string[];
  readonly resolveHost?: (hostname: string) => Promise<readonly ResolvedAddress[]>;
  readonly transport?: NetworkTransport;
  readonly now?: () => number;
}

interface ValidatedTarget {
  readonly url: URL;
  readonly hostname: string;
  readonly pinned: ResolvedAddress;
}

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_REQUEST_BYTES = 1_048_576;
export const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576;
export const DEFAULT_MAX_REDIRECTS = 5;

const ENCODER = new TextEncoder();

export function normalizePositiveInt(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) {
    throw new NetworkError("INVALID_URL", "Numeric limit must be a positive finite number");
  }
  return Math.min(Math.floor(value), max);
}

function resolveDns(hostname: string): Promise<readonly ResolvedAddress[]> {
  return new Promise((resolve, reject) => {
    lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) {
        reject(new NetworkError("DNS_FAILED", `DNS resolution failed for ${hostname}`, { cause: err }));
        return;
      }
      const mapped: ResolvedAddress[] = addresses.map((entry) => ({
        address: entry.address,
        family: entry.family === 6 ? 6 : 4,
      }));
      resolve(mapped);
    });
  });
}

function parseAndCheckProtocol(rawUrl: string, allowHttp: boolean, reqAllowHttp?: boolean): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch (err) {
    throw new NetworkError("INVALID_URL", "Invalid URL", { cause: err });
  }
  if (url.username !== "" || url.password !== "") {
    throw new NetworkError("INVALID_URL", "Credentials in URL are not allowed");
  }
  const httpPermitted = allowHttp && reqAllowHttp !== false;
  if (url.protocol === "https:" || (url.protocol === "http:" && httpPermitted)) return url;
  throw new NetworkError("PROTOCOL_BLOCKED", `Blocked protocol: ${url.protocol}`);
}

function checkAllowedHost(hostname: string, allowedHosts?: readonly string[]): void {
  if (!allowedHosts) return;
  const allowed = new Set(allowedHosts.map(stripHostBrackets));
  if (!allowed.has(hostname)) {
    throw new NetworkError("SSRF_BLOCKED", `Host is not in allowlist: ${hostname}`);
  }
}

function validateResolvedList(hostname: string, resolved: readonly ResolvedAddress[]): ResolvedAddress {
  const first = resolved[0];
  if (!first) throw new NetworkError("DNS_FAILED", `No DNS records for ${hostname}`);
  for (const entry of resolved) {
    const reason = classifyBlockedIp(entry.address);
    if (reason) throw new NetworkError("SSRF_BLOCKED", `Resolved IP blocked (${reason})`);
  }
  return first;
}

async function resolveAndCheckIp(
  hostname: string,
  resolveHost: (host: string) => Promise<readonly ResolvedAddress[]>,
): Promise<ResolvedAddress> {
  if (hostname.includes("%") || isBlockedHostname(hostname)) {
    throw new NetworkError("SSRF_BLOCKED", `Blocked hostname: ${hostname}`);
  }
  const literalFamily = isIP(hostname);
  if (literalFamily === 4 || literalFamily === 6) {
    const reason = classifyBlockedIp(hostname);
    if (reason) throw new NetworkError("SSRF_BLOCKED", `Blocked IP (${reason})`);
    return { address: hostname, family: literalFamily };
  }
  return validateResolvedList(hostname, await resolveHost(hostname));
}

export async function validateTarget(
  rawUrl: string,
  options: NetworkGatewayOptions,
  reqAllowHttp?: boolean,
): Promise<ValidatedTarget> {
  const url = parseAndCheckProtocol(rawUrl, options.allowHttp === true, reqAllowHttp);
  const hostname = stripHostBrackets(url.hostname);
  if (!hostname) throw new NetworkError("INVALID_URL", "URL hostname is empty");
  checkAllowedHost(hostname, options.allowedHosts);
  const resolver = options.resolveHost ?? resolveDns;
  const pinned = await resolveAndCheckIp(hostname, resolver);
  return { url, hostname, pinned };
}

export function toBodyBytes(body: string | Uint8Array | undefined, maxBytes: number): Uint8Array | undefined {
  if (body === undefined) return undefined;
  const bytes = typeof body === "string" ? ENCODER.encode(body) : body;
  if (bytes.byteLength > maxBytes) {
    throw new NetworkError("REQUEST_TOO_LARGE", `Request body exceeds ${String(maxBytes)} bytes`);
  }
  return bytes;
}

const CONTROL_CHARS = /[\r\n\0]/;

export function sanitizeHeaders(headers?: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.trim().toLowerCase();
    if (!lower || CONTROL_CHARS.test(lower) || CONTROL_CHARS.test(value)) {
      throw new NetworkError("INVALID_URL", "Invalid header name or value");
    }
    if (lower === "host" || lower === "content-length") continue;
    out[lower] = value;
  }
  return out;
}

export const redactUrlForLog = (url: URL): string => `${url.origin}${url.pathname}`;
