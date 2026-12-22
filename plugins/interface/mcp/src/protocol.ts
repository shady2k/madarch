import { invokeTool, listTools, type McpOperations } from "./tools.ts";
type JsonRpcId = string | number | null;
interface JsonRpcError {
  readonly code: number;
  readonly message: string;
}
export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: JsonRpcId;
  readonly result?: unknown;
  readonly error?: JsonRpcError;
}
interface McpServerMeta {
  readonly name: string;
  readonly version: string;
}
interface ParsedRequest {
  readonly hasId: boolean;
  readonly id: JsonRpcId;
  readonly method: string;
  readonly params: unknown;
}
const SUPPORTED_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"] as const;
const DEFAULT_VERSION = "2025-06-18";
function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
export function rpcError(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return Object.freeze({ jsonrpc: "2.0" as const, id, error: Object.freeze({ code, message }) });
}
function rpcOk(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return Object.freeze({ jsonrpc: "2.0" as const, id, result });
}
function isId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === "string" || typeof value === "number";
}
function parseRequest(message: unknown): ParsedRequest | JsonRpcResponse {
  if (!isPlainObject(message)) return rpcError(null, -32600, "Invalid Request");
  const hasId = Object.hasOwn(message, "id");
  const id = hasId ? message.id : null;
  if (!isId(id)) return rpcError(null, -32600, "Invalid Request");
  if (message["jsonrpc"] !== "2.0" || typeof message["method"] !== "string" || !message["method"]) {
    return rpcError(id, -32600, "Invalid Request");
  }
  return { hasId, id, method: message["method"], params: message["params"] };
}
function negotiateVersion(params: unknown): string {
  if (!isPlainObject(params)) return DEFAULT_VERSION;
  const requested = params["protocolVersion"];
  if (typeof requested === "string" && (SUPPORTED_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return DEFAULT_VERSION;
}
function parseToolCall(params: unknown): { name: string; args: Readonly<Record<string, unknown>> } | null {
  if (!isPlainObject(params)) return null;
  const request: { readonly name?: unknown; readonly arguments?: unknown } = params;
  const { name, arguments: args } = request;
  if (typeof name !== "string" || !name.trim()) return null;
  if (args !== undefined && !isPlainObject(args)) return null;
  return { name, args: args ?? {} };
}
async function callTool(ops: McpOperations, req: ParsedRequest, signal: AbortSignal): Promise<JsonRpcResponse> {
  const parsed = parseToolCall(req.params);
  if (!parsed) return rpcError(req.id, -32602, "Invalid params");
  try {
    const result = await invokeTool(ops, parsed.name, parsed.args, signal);
    return rpcOk(req.id, {
      content: [{ type: "text", text: JSON.stringify(result ?? null) }],
      ...(isPlainObject(result) ? { structuredContent: result } : {}),
    });
  } catch (error) {
    return rpcOk(req.id, { content: [{ type: "text", text: errorMessage(error) }], isError: true });
  }
}
async function dispatch(
  req: ParsedRequest,
  ops: McpOperations,
  meta: McpServerMeta,
  signal: AbortSignal,
): Promise<JsonRpcResponse | undefined> {
  if (req.method === "notifications/initialized") return undefined;
  if (req.method === "initialize") {
    const version = negotiateVersion(req.params);
    return rpcOk(req.id, {
      protocolVersion: version,
      capabilities: { tools: {} },
      serverInfo: meta,
    });
  }
  if (req.method === "ping") return rpcOk(req.id, {});
  if (req.method === "tools/list") return rpcOk(req.id, await listTools(ops));
  if (req.method === "tools/call") return callTool(ops, req, signal);
  return rpcError(req.id, -32601, `Method not found: ${req.method}`);
}
function abortError(id: JsonRpcId, lifecycle: AbortSignal): JsonRpcResponse {
  return lifecycle.aborted ? rpcError(id, -32000, "MCP adapter stopped") : rpcError(id, -32001, "Request aborted");
}
export async function handleRpcMessage(
  message: unknown,
  ops: McpOperations,
  meta: McpServerMeta,
  lifecycle: AbortSignal,
  callerSignal?: AbortSignal,
): Promise<JsonRpcResponse | undefined> {
  const parsed = parseRequest(message);
  if (!("method" in parsed)) return parsed;
  if (lifecycle.aborted || callerSignal?.aborted) return parsed.hasId ? abortError(parsed.id, lifecycle) : undefined;
  const signal = callerSignal ? AbortSignal.any([lifecycle, callerSignal]) : lifecycle;
  const response = await dispatch(parsed, ops, meta, signal).catch(() =>
    rpcError(parsed.id, -32000, "Operation discovery unavailable"),
  );
  return parsed.hasId ? response : undefined;
}
