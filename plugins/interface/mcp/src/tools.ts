import type { Operations } from "@madarch/contract-operations";

const generic = { type: "object", additionalProperties: true };
const noInput = { type: "object", additionalProperties: false };
const discovery = [
  { name: "operations.list", description: "List permitted operations.", inputSchema: noInput },
  { name: "operations.describe", description: "Describe a permitted operation using {name}.", inputSchema: generic },
  { name: "operations.invoke", description: "Call a permitted operation using {name, input}.", inputSchema: generic },
];
const graphNames = ["graph.schema", "graph.search", "graph.show", "graph.text"];

export function listTools(ops: Operations) {
  const graphTools = graphNames.flatMap((name) => {
    const desc = ops.describe(name);
    return desc
      ? [{ name, description: desc.description, inputSchema: name === "graph.schema" ? noInput : generic }]
      : [];
  });
  return { tools: [...discovery, ...graphTools] };
}

export async function invokeTool(
  ops: Operations,
  name: string,
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<unknown> {
  if (name === "operations.list") return { operations: ops.list() };
  if (name !== "operations.describe" && name !== "operations.invoke") return ops.invoke(name, args, signal);
  const request: { readonly name?: unknown; readonly input?: unknown } = args;
  if (typeof request.name !== "string") throw new Error("Expected operation name");
  if (name === "operations.invoke") return ops.invoke(request.name, request.input ?? {}, signal);
  const descriptor = ops.describe(request.name);
  if (!descriptor) throw new Error("Operation not found");
  return descriptor;
}
