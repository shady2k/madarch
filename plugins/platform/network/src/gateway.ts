import type { Logger } from "@madarch/plugin-api";
import {
  NetworkError,
  type NetworkGateway,
  type NetworkRequest,
  type NetworkResponse,
} from "@madarch/contract-network";
import { abortErrorFrom } from "./dns.ts";
import {
  DEFAULT_MAX_REQUEST_BYTES,
  redactUrlForLog,
  sanitizeHeaders,
  toBodyBytes,
  validateTarget,
  type NetworkGatewayOptions,
  type NetworkTransport,
  type NetworkTransportResponse,
} from "./policy.ts";
import { nextRedirectHop, REDIRECT_STATUSES, resolveLimits, type HopState, type RequestLimits } from "./redirect.ts";
import { defaultNodeTransport } from "./transport.ts";

function createTimeoutScope(timeoutMs: number, caller?: AbortSignal): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new NetworkError("TIMEOUT", `Request timed out after ${String(timeoutMs)}ms`));
  }, timeoutMs);
  const onCallerAbort = () => {
    controller.abort(new NetworkError("ABORTED", "Caller aborted request", { cause: caller?.reason }));
  };
  if (caller?.aborted) onCallerAbort();
  else caller?.addEventListener("abort", onCallerAbort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      caller?.removeEventListener("abort", onCallerAbort);
    },
  };
}

function normalizeError(err: unknown, signal: AbortSignal): NetworkError {
  if (err instanceof NetworkError) return err;
  if (signal.aborted && signal.reason instanceof NetworkError) return signal.reason;
  return new NetworkError("NETWORK_ERROR", "Network request failed", { cause: err });
}

function safeLogUrl(rawUrl: string): string {
  try {
    return redactUrlForLog(new URL(rawUrl));
  } catch {
    return "<invalid-url>";
  }
}

function buildResponse(res: NetworkTransportResponse, finalUrl: URL, redirects: number): NetworkResponse {
  return {
    status: res.status,
    url: finalUrl.toString(),
    headers: res.headers,
    body: res.body,
    byteLength: res.body.byteLength,
    durationMs: 0,
    redirects,
  };
}

async function sendHop(
  transport: NetworkTransport,
  state: HopState,
  maxResponseBytes: number,
  options: NetworkGatewayOptions,
  signal: AbortSignal,
  reqAllowHttp?: boolean,
): Promise<{ res: NetworkTransportResponse; targetUrl: URL }> {
  const target = await validateTarget(state.url, options, signal, reqAllowHttp);
  if (signal.aborted) throw abortErrorFrom(signal);
  const bodyProp = state.body !== undefined ? { body: state.body } : {};
  const res = await transport.send({
    url: target.url,
    method: state.method,
    headers: state.headers,
    ...bodyProp,
    pinned: target.pinned,
    maxResponseBytes,
    signal,
  });
  return { res, targetUrl: target.url };
}

async function runRedirectLoop(
  initial: HopState,
  limits: RequestLimits,
  options: NetworkGatewayOptions,
  signal: AbortSignal,
  reqAllowHttp?: boolean,
): Promise<{ response: NetworkResponse; finalUrl: URL }> {
  const transport = options.transport ?? defaultNodeTransport;
  let state = initial;
  for (;;) {
    if (signal.aborted) throw abortErrorFrom(signal);
    const { res, targetUrl } = await sendHop(transport, state, limits.maxResponseBytes, options, signal, reqAllowHttp);
    const location = res.headers.location;
    if (!REDIRECT_STATUSES.has(res.status) || !location) {
      return { finalUrl: targetUrl, response: buildResponse(res, targetUrl, state.redirects) };
    }
    if (state.redirects >= limits.maxRedirects) {
      throw new NetworkError("TOO_MANY_REDIRECTS", `Exceeded max redirects (${String(limits.maxRedirects)})`);
    }
    state = nextRedirectHop(state, targetUrl, res.status, location);
  }
}

async function executeRequest(
  req: NetworkRequest,
  options: NetworkGatewayOptions,
  log: Logger,
  now: () => number,
): Promise<NetworkResponse> {
  const started = now();
  const method = req.method ?? "GET";
  const limits = resolveLimits(req, options);
  const scope = createTimeoutScope(limits.timeoutMs, req.signal);
  try {
    const body = toBodyBytes(req.body, options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES);
    const state: HopState = { url: req.url, method, headers: sanitizeHeaders(req.headers), body, redirects: 0 };
    const { response, finalUrl } = await runRedirectLoop(state, limits, options, scope.signal, req.allowHttp);
    const durationMs = Math.max(0, now() - started);
    const meta = { status: response.status, bytes: response.byteLength, durationMs, redirects: response.redirects };
    log.log("network.request", { method, url: redactUrlForLog(finalUrl), ...meta });
    return { ...response, durationMs };
  } catch (err) {
    const normalized = normalizeError(err, scope.signal);
    const durationMs = Math.max(0, now() - started);
    log.log("network.request", { method, url: safeLogUrl(req.url), code: normalized.code, durationMs });
    throw normalized;
  } finally {
    scope.dispose();
  }
}

export function createNetworkGateway(
  options: NetworkGatewayOptions = {},
  log: Logger = { log: () => undefined },
): NetworkGateway {
  const now = options.now ?? (() => Date.now());
  return Object.freeze({
    request: (req: NetworkRequest) => executeRequest(req, options, log, now),
  });
}
