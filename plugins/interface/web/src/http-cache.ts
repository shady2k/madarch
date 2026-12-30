import { createHash } from "node:crypto";
import { brotliCompress, constants, gzip } from "node:zlib";

export const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
export const REVALIDATE_CACHE = "no-cache";

type ContentEncoding = "br" | "gzip";

function quality(params: readonly string[]): number {
  const param = params.find((item) => item.split("=")[0]?.trim().toLowerCase() === "q");
  if (!param) return 1;
  const parsed = Number.parseFloat(param.split("=")[1] ?? "");
  return Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 0;
}

function encodingWeights(header: string | null): Map<string, number> {
  const weights = new Map<string, number>();
  if (!header) return weights;
  for (const part of header.split(",")) {
    const [rawName = "", ...params] = part.split(";");
    const name = rawName.trim().toLowerCase();
    if (name) weights.set(name, quality(params));
  }
  return weights;
}

export function chooseEncoding(header: string | null): ContentEncoding | undefined {
  if (!header) return undefined;
  const weights = encodingWeights(header);
  const wildcard = weights.get("*") ?? 0;
  const weight = (name: ContentEncoding) => (weights.has(name) ? (weights.get(name) ?? 0) : wildcard);
  const br = weight("br");
  const gzipWeight = weight("gzip");
  if (br <= 0 && gzipWeight <= 0) return undefined;
  if (br >= gzipWeight) return "br";
  return "gzip";
}

const COMPRESSIBLE_APPLICATION_TYPES = new Set([
  "application/json",
  "application/javascript",
  "application/xml",
  "application/ecmascript",
]);

function isCompressibleType(contentType: string | null): boolean {
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    (type.startsWith("text/") && type !== "text/event-stream") ||
    COMPRESSIBLE_APPLICATION_TYPES.has(type) ||
    type.endsWith("+json") ||
    type.endsWith("+xml")
  );
}

function appendVary(headers: Headers, value: string): void {
  const existing = headers.get("vary");
  if (!existing) {
    headers.set("vary", value);
    return;
  }
  const values = existing.split(",").map((item) => item.trim().toLowerCase());
  if (values.includes(value.toLowerCase()) || values.includes("*")) return;
  headers.set("vary", `${existing}, ${value}`);
}

function compressBody(data: Uint8Array, encoding: ContentEncoding): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const done = (error: Error | null, result: Buffer) => {
      if (error) reject(error);
      else resolve(result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength) as ArrayBuffer);
    };
    if (encoding === "br") {
      brotliCompress(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }, done);
    } else {
      gzip(data, { level: 6 }, done);
    }
  });
}

const weakEtag = (data: Uint8Array): string =>
  `W/"${createHash("sha256").update(data).digest("base64url").slice(0, 20)}"`;

function normalizeTag(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed;
}

function ifNoneMatchMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  const expected = normalizeTag(etag);
  return header.split(",").some((item) => {
    const tag = item.trim();
    return tag === "*" || normalizeTag(tag) === expected;
  });
}

function isEventStream(headers: Headers): boolean {
  return (headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "") === "text/event-stream";
}

function revalidates(headers: Headers): boolean {
  if (isEventStream(headers)) return false;
  const cacheControl = headers.get("cache-control");
  if (!cacheControl) return false;
  const directives = cacheControl.split(",").map((directive) => directive.trim().toLowerCase());
  return directives.includes("no-cache") && !directives.includes("no-store");
}

function notModifiedResponse(request: Request, headers: Headers, data: Uint8Array): Response | undefined {
  const etag = weakEtag(data);
  headers.set("etag", etag);
  if (!ifNoneMatchMatches(request.headers.get("if-none-match"), etag)) return undefined;
  headers.delete("content-type");
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.delete("transfer-encoding");
  return new Response(null, { status: 304, headers });
}

async function compressedResponse(
  response: Response,
  headers: Headers,
  data: Uint8Array,
  encoding: ContentEncoding,
): Promise<Response> {
  const compressed = await compressBody(data, encoding);
  headers.delete("content-length");
  headers.set("content-encoding", encoding);
  headers.set("content-length", String(compressed.byteLength));
  return new Response(compressed, { status: response.status, statusText: response.statusText, headers });
}

function needsTransform(request: Request, response: Response): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  return ![204, 205, 304].includes(response.status);
}

function compressionPlan(request: Request, response: Response, headers: Headers) {
  const compressible =
    response.body !== null && !headers.has("content-encoding") && isCompressibleType(headers.get("content-type"));
  if (compressible) appendVary(headers, "Accept-Encoding");
  return {
    compressible,
    encoding: compressible ? chooseEncoding(request.headers.get("accept-encoding")) : undefined,
  };
}

function passThroughResponse(response: Response, headers: Headers, compressible: boolean): Response {
  if (!compressible) return response;
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function finalizeHttpResponse(request: Request, response: Response): Promise<Response> {
  if (!needsTransform(request, response)) return response;
  const headers = new Headers(response.headers);
  const revalidate = revalidates(headers);
  const plan = compressionPlan(request, response, headers);
  if (!revalidate && !plan.encoding) return passThroughResponse(response, headers, plan.compressible);
  const original = new Uint8Array(await response.arrayBuffer());
  if (revalidate) {
    const notModified = notModifiedResponse(request, headers, original);
    if (notModified) return notModified;
  }
  return plan.encoding
    ? compressedResponse(response, headers, original, plan.encoding)
    : new Response(original, { status: response.status, statusText: response.statusText, headers });
}
