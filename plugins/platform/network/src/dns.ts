import { lookup } from "node:dns";
import { isIP } from "node:net";
import { NetworkError } from "@madarch/contract-network";
import { classifyBlockedIp, isBlockedHostname } from "./ip.ts";

export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export type HostResolver = (hostname: string, signal: AbortSignal) => Promise<readonly ResolvedAddress[]>;

export function abortErrorFrom(signal: AbortSignal): NetworkError {
  try {
    signal.throwIfAborted();
  } catch (reason) {
    if (reason instanceof NetworkError) return reason;
    return new NetworkError("ABORTED", "Request aborted", { cause: reason });
  }
  return new NetworkError("ABORTED", "Request aborted", { cause: undefined });
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortErrorFrom(signal));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      finish(() => {
        reject(abortErrorFrom(signal));
      });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        finish(() => {
          resolve(value);
        });
      },
      (err: unknown) => {
        finish(() => {
          reject(err instanceof Error ? err : new Error("DNS resolution failed", { cause: err }));
        });
      },
    );
  });
}

function resolveDns(hostname: string, signal: AbortSignal): Promise<readonly ResolvedAddress[]> {
  if (signal.aborted) return Promise.reject(abortErrorFrom(signal));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      finish(() => {
        reject(abortErrorFrom(signal));
      });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) {
        finish(() => {
          reject(new NetworkError("DNS_FAILED", `DNS resolution failed for ${hostname}`, { cause: err }));
        });
        return;
      }
      const mapped = addresses.map(
        (entry): ResolvedAddress => ({
          address: entry.address,
          family: entry.family === 6 ? 6 : 4,
        }),
      );
      finish(() => {
        resolve(mapped);
      });
    });
  });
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

function checkLiteralAddress(hostname: string): ResolvedAddress | undefined {
  if (hostname.includes("%") || isBlockedHostname(hostname)) {
    throw new NetworkError("SSRF_BLOCKED", `Blocked hostname: ${hostname}`);
  }
  const literalFamily = isIP(hostname);
  if (literalFamily !== 4 && literalFamily !== 6) return undefined;
  const reason = classifyBlockedIp(hostname);
  if (reason) throw new NetworkError("SSRF_BLOCKED", `Blocked IP (${reason})`);
  return { address: hostname, family: literalFamily };
}

export async function resolveAndCheckIp(
  hostname: string,
  signal: AbortSignal,
  customResolver?: HostResolver,
): Promise<ResolvedAddress> {
  if (signal.aborted) throw abortErrorFrom(signal);
  const literal = checkLiteralAddress(hostname);
  if (literal) return literal;
  const resolved = customResolver
    ? await raceWithAbort(customResolver(hostname, signal), signal)
    : await resolveDns(hostname, signal);
  return validateResolvedList(hostname, resolved);
}
