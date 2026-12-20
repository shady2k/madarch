import type { ServiceToken } from "@madarch/plugin-api";

export type NetworkMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";

export type NetworkErrorCode =
  | "INVALID_URL"
  | "PROTOCOL_BLOCKED"
  | "SSRF_BLOCKED"
  | "DNS_FAILED"
  | "TIMEOUT"
  | "REQUEST_TOO_LARGE"
  | "RESPONSE_TOO_LARGE"
  | "TOO_MANY_REDIRECTS"
  | "ABORTED"
  | "NETWORK_ERROR";

export interface NetworkRequest {
  readonly url: string;
  readonly method?: NetworkMethod;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly maxRedirects?: number;
  readonly allowHttp?: boolean;
  readonly signal?: AbortSignal;
}

export interface NetworkResponse {
  readonly status: number;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  readonly byteLength: number;
  readonly durationMs: number;
  readonly redirects: number;
}

export interface NetworkGateway {
  request(req: NetworkRequest): Promise<NetworkResponse>;
}

export class NetworkError extends Error {
  readonly code: NetworkErrorCode;

  constructor(code: NetworkErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "NetworkError";
    this.code = code;
  }
}

export const network: ServiceToken<NetworkGateway> = { name: "network", version: "1.0.0" };
