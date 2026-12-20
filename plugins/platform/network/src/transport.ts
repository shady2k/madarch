import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { NetworkError } from "@madarch/contract-network";
import type { NetworkTransport, NetworkTransportRequest, NetworkTransportResponse, ResolvedAddress } from "./policy.ts";
import { stripHostBrackets } from "./ip.ts";

function flattenHeaders(raw: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

function pinnedLookup(pinned: ResolvedAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }
    callback(null, pinned.address, pinned.family);
  };
}

function declaredLength(headers: IncomingHttpHeaders): number | undefined {
  const raw = headers["content-length"];
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) return undefined;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) ? n : undefined;
}

function buildRequestOptions(req: NetworkTransportRequest): HttpsRequestOptions {
  const hostname = stripHostBrackets(req.url.hostname);
  const headers: Record<string, string> = { ...req.headers };
  if (req.body !== undefined) headers["content-length"] = String(req.body.byteLength);
  const port = req.url.port ? Number(req.url.port) : req.url.protocol === "https:" ? 443 : 80;
  const base: HttpsRequestOptions = {
    protocol: req.url.protocol,
    hostname,
    port,
    path: `${req.url.pathname}${req.url.search}`,
    method: req.method,
    headers,
    lookup: pinnedLookup(req.pinned),
  };
  if (req.url.protocol === "https:" && isIP(hostname) === 0) base.servername = hostname;
  return base;
}

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function readBoundedResponse(
  res: IncomingMessage,
  maxBytes: number,
  fail: (err: NetworkError) => void,
  succeed: (out: NetworkTransportResponse) => void,
): void {
  const length = declaredLength(res.headers);
  if (length !== undefined && length > maxBytes) {
    res.destroy();
    fail(new NetworkError("RESPONSE_TOO_LARGE", `Response exceeds ${String(maxBytes)} bytes`));
    return;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  res.on("data", (chunk: Uint8Array) => {
    total += chunk.byteLength;
    if (total > maxBytes) {
      res.destroy();
      fail(new NetworkError("RESPONSE_TOO_LARGE", `Response exceeds ${String(maxBytes)} bytes`));
      return;
    }
    chunks.push(chunk);
  });
  res.on("end", () => {
    succeed({ status: res.statusCode ?? 0, headers: flattenHeaders(res.headers), body: concatChunks(chunks, total) });
  });
  res.on("error", (err) => {
    fail(new NetworkError("NETWORK_ERROR", "Response stream failed", { cause: err }));
  });
}

function abortErrorFrom(signal: AbortSignal): NetworkError {
  const reason: unknown = signal.reason;
  if (reason instanceof NetworkError) return reason;
  return new NetworkError("ABORTED", "Request aborted", { cause: reason });
}

export const defaultNodeTransport: NetworkTransport = {
  send(req: NetworkTransportRequest): Promise<NetworkTransportResponse> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const clientReq = (req.url.protocol === "https:" ? httpsRequest : httpRequest)(buildRequestOptions(req));
      const cleanup = () => {
        req.signal.removeEventListener("abort", onAbort);
      };
      const fail = (err: NetworkError) => {
        if (settled) return;
        settled = true;
        cleanup();
        clientReq.destroy();
        reject(err);
      };
      const succeed = (out: NetworkTransportResponse) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(out);
      };
      const onAbort = () => {
        fail(abortErrorFrom(req.signal));
      };
      if (req.signal.aborted) {
        onAbort();
        return;
      }
      req.signal.addEventListener("abort", onAbort, { once: true });
      clientReq.on("response", (res) => {
        readBoundedResponse(res, req.maxResponseBytes, fail, succeed);
      });
      clientReq.on("error", (err) => {
        fail(new NetworkError("NETWORK_ERROR", "HTTP request failed", { cause: err }));
      });
      if (req.body !== undefined) clientReq.write(req.body);
      clientReq.end();
    });
  },
};
