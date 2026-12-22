import { operations, type OperationDescriptor, type Operations } from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { McpOperations } from "./tools.ts";
import { handleRpcMessage, rpcError, type JsonRpcResponse } from "./protocol.ts";
export type { JsonRpcResponse };
export interface McpAdapter {
  list(): readonly string[];
  describe(name: string): OperationDescriptor | undefined;
  invoke(name: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
  handle(message: unknown, signal?: AbortSignal): Promise<JsonRpcResponse | undefined>;
  handleLine(line: string, signal?: AbortSignal): Promise<string | undefined>;
}
interface McpOptions {
  readonly serverName?: string;
  readonly serverVersion?: string;
}
export const mcp: ServiceToken<McpAdapter> = { name: "mcp", version: "1.0.0" };
const defaults = { name: "madarch-mcp", version: "0.1.0" };
export function mcpClient(ops: McpOperations, meta = defaults, lifecycle = new AbortController().signal) {
  const handle = (message: unknown, signal?: AbortSignal) => handleRpcMessage(message, ops, meta, lifecycle, signal);
  const handleLine = async (line: string, signal?: AbortSignal) => {
    let decoded: unknown;
    try {
      decoded = JSON.parse(line);
    } catch {
      return JSON.stringify(rpcError(null, -32700, "Parse error"));
    }
    const response = await handle(decoded, signal);
    return response === undefined ? undefined : JSON.stringify(response);
  };
  return { handle, handleLine };
}
function makeAdapter(ops: Operations, meta: { name: string; version: string }, lifecycle: AbortSignal): McpAdapter {
  const assertActive = () => {
    if (lifecycle.aborted) throw new Error("MCP adapter stopped");
  };
  return Object.freeze({
    list: () => {
      assertActive();
      return ops.list();
    },
    describe: (name: string) => {
      assertActive();
      return ops.describe(name);
    },
    invoke: (name: string, input: unknown, signal?: AbortSignal) => {
      assertActive();
      const combined = AbortSignal.any(signal ? [lifecycle, signal] : [lifecycle]);
      combined.throwIfAborted();
      return ops.invoke(name, input, combined);
    },
    ...mcpClient(ops, meta, lifecycle),
  });
}
export function createMcp(options: McpOptions = {}): Plugin {
  const meta = Object.freeze({
    name: options.serverName ?? defaults.name,
    version: options.serverVersion ?? defaults.version,
  });
  return {
    manifest: { id: "mcp", requires: [operations.name], provides: [mcp.name] },
    setup(ctx) {
      const ops = ctx.get(operations);
      if (!ops) throw new Error("Missing operations");
      const lifecycle = new AbortController();
      ctx.effect(() => () => {
        lifecycle.abort(new Error("MCP adapter stopped"));
      });
      ctx.provide(mcp, makeAdapter(ops, meta, lifecycle.signal));
    },
  };
}
