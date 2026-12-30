import { jsonValueDefinitions, jsonValueRef } from "@madarch/plugin-api";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import type { OperationDescriptor, Operations } from "@madarch/contract-operations";
type McpOperations = {
  list(): readonly string[] | Promise<readonly string[]>;
  describe(name: string): OperationDescriptor | undefined | Promise<OperationDescriptor | undefined>;
  invoke: Operations["invoke"];
};
const generic = { type: "object" as const, additionalProperties: true };
const noInput = { type: "object" as const, additionalProperties: false };
const describeInput = {
  type: "object" as const,
  additionalProperties: false,
  required: ["name"],
  properties: { name: { type: "string" as const, minLength: 1 } },
};
// Count JSON depth from the operation input, not the MCP envelope.
const invokeInput = {
  ...describeInput,
  properties: { ...describeInput.properties, input: jsonValueRef() },
  definitions: jsonValueDefinitions(),
};
const checkInvoke = fromJsonSchema(invokeInput)["~standard"].validate;
const discovery = [
  { name: "operations.list", description: "List permitted operations.", inputSchema: noInput },
  {
    name: "operations.describe",
    description: "Describe a permitted operation using {name}.",
    inputSchema: describeInput,
  },
  {
    name: "operations.invoke",
    description: "Call a permitted operation using {name, input}.",
    inputSchema: invokeInput,
  },
];
const graphNames = ["graph.schema", "graph.search", "graph.show", "graph.text"];
export async function listTools(ops: McpOperations) {
  const names = new Set(await ops.list());
  return {
    tools: [
      ...discovery,
      ...(names.has("graph.impact")
        ? [
            {
              name: "madarch_impact",
              description:
                "Analyze impact: id, direction (dependents, dependencies, both), depth, to (shortest path), edgeTypes, entityTypes, limit, cursor",
              inputSchema: generic,
            },
          ]
        : []),
      ...graphNames
        .filter((name) => names.has(name))
        .map((name) => ({ name, description: name, inputSchema: name === "graph.schema" ? noInput : generic })),
    ],
  };
}
function validateDescribeArgs(args: unknown): string {
  if (args === null || typeof args !== "object" || Array.isArray(args)) throw new Error("Invalid input");
  const keys = Object.keys(args);
  if (keys.length !== 1 || keys[0] !== "name") throw new Error("Invalid input");
  const opName: unknown = Reflect.get(args, "name");
  if (typeof opName !== "string" || opName.length < 1) throw new Error("Expected operation name");
  return opName;
}
const toolOperations = new Map([["madarch_impact", "graph.impact"]]);
const operationForTool = (name: string) => toolOperations.get(name) ?? name;
export async function invokeTool(
  ops: McpOperations,
  name: string,
  args: Readonly<Record<string, unknown>> & { readonly name?: unknown; readonly input?: unknown },
  signal: AbortSignal,
): Promise<unknown> {
  if (name === "operations.list") return { operations: await ops.list() };
  if (name !== "operations.describe" && name !== "operations.invoke")
    return ops.invoke(operationForTool(name), args, signal);
  if (name === "operations.invoke") {
    const checked = await checkInvoke(args);
    if (checked.issues) throw new Error("Invalid input");
    const { name, input } = checked.value as { name: string; input?: unknown };
    return ops.invoke(name, input ?? {}, signal);
  }
  const descriptor = await ops.describe(validateDescribeArgs(args));
  if (!descriptor) throw new Error("Operation not found");
  return descriptor;
}
