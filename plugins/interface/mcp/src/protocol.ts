import type { Operations } from "@madarch/contract-operations";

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

function parseId(value: unknown): { valid: boolean; id: JsonRpcId } {
  if (typeof value === "string" || typeof value === "number" || value === null) return { valid: true, id: value };
  return { valid: false, id: null };
}

function parseRequest(message: unknown): ParsedRequest | JsonRpcResponse {
  if (!isPlainObject(message)) return rpcError(null, -32600, "Invalid Request");
  const hasId = Object.hasOwn(message, "id");
  const parsedId = hasId ? parseId(message["id"]) : { valid: true, id: null };
  if (!parsedId.valid) return rpcError(null, -32600, "Invalid Request");
  if (message["jsonrpc"] !== "2.0" || typeof message["method"] !== "string" || !message["method"]) {
    return rpcError(parsedId.id, -32600, "Invalid Request");
  }
  return { hasId, id: parsedId.id, method: message["method"], params: message["params"] };
}

function negotiateVersion(params: unknown): string {
  if (!isPlainObject(params)) return DEFAULT_VERSION;
  const requested = params["protocolVersion"];
  if (typeof requested === "string" && (SUPPORTED_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return DEFAULT_VERSION;
}

function listTools(ops: Operations) {
  const tools = [];
  for (const name of ops.list()) {
    const desc = ops.describe(name);
    if (!desc) continue;
    tools.push({
      name: desc.name,
      description: desc.description,
      inputSchema: { type: "object", additionalProperties: true },
    });
  }
  return { tools };
}

function parseToolCall(params: unknown): { name: string; args: Readonly<Record<string, unknown>> } | null {
  if (!isPlainObject(params)) return null;
  const name = params["name"];
  const args = params["arguments"];
  if (typeof name !== "string" || !name.trim()) return null;
  if (args !== undefined && !isPlainObject(args)) return null;
  return { name, args: args ?? {} };
}

async function callTool(
  ops: Operations,
  params: unknown,
  signal: AbortSignal,
): Promise<{ ok: true; value: unknown } | { ok: false; code: number; message: string }> {
  const parsed = parseToolCall(params);
  if (!parsed) return { ok: false, code: -32602, message: "Invalid params" };
  try {
    const result = await ops.invoke(parsed.name, parsed.args, signal);
    const value = {
      content: [{ type: "text", text: JSON.stringify(result ?? null) }],
      ...(isPlainObject(result) ? { structuredContent: result } : {}),
    };
    return { ok: true, value };
  } catch (error) {
    return { ok: true, value: { content: [{ type: "text", text: errorMessage(error) }], isError: true } };
  }
}

async function dispatch(
  req: ParsedRequest,
  ops: Operations,
  meta: McpServerMeta,
  signal: AbortSignal,
): Promise<JsonRpcResponse | undefined> {
  if (req.method === "notifications/initialized") return undefined;
  if (req.method === "initialize") {
    const version = negotiateVersion(req.params);
    return rpcOk(req.id, { protocolVersion: version, capabilities: { tools: {} }, serverInfo: meta });
  }
  if (req.method === "ping") return rpcOk(req.id, {});
  if (req.method === "tools/list") return rpcOk(req.id, listTools(ops));
  if (req.method === "tools/call") {
    const res = await callTool(ops, req.params, signal);
    return res.ok ? rpcOk(req.id, res.value) : rpcError(req.id, res.code, res.message);
  }
  return rpcError(req.id, -32601, `Method not found: ${req.method}`);
}

function checkAbort(parsed: ParsedRequest, lifecycle: AbortSignal, callerSignal?: AbortSignal): JsonRpcResponse | null {
  if (!lifecycle.aborted && !callerSignal?.aborted) return null;
  if (!parsed.hasId) return null;
  return lifecycle.aborted
    ? rpcError(parsed.id, -32000, "MCP adapter stopped")
    : rpcError(parsed.id, -32001, "Request aborted");
}

export async function handleRpcMessage(
  message: unknown,
  ops: Operations,
  meta: McpServerMeta,
  lifecycle: AbortSignal,
  callerSignal?: AbortSignal,
): Promise<JsonRpcResponse | undefined> {
  const parsed = parseRequest(message);
  if (!("method" in parsed)) return parsed;
  if (lifecycle.aborted || callerSignal?.aborted) return checkAbort(parsed, lifecycle, callerSignal) ?? undefined;
  const signal = callerSignal ? AbortSignal.any([lifecycle, callerSignal]) : lifecycle;
  const response = await dispatch(parsed, ops, meta, signal);
  return parsed.hasId ? response : undefined;
}
