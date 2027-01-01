import { jsonValueDefinitions, jsonValueRef } from "@madarch/plugin-api";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import type { OperationDescriptor, Operations } from "@madarch/contract-operations";
import { listOperations } from "@madarch/contract-operations";
type McpOperations = {
  describeAll?(): readonly OperationDescriptor[] | Promise<readonly OperationDescriptor[]>;
  list(): readonly string[] | Promise<readonly string[]>;
  describe(name: string): OperationDescriptor | undefined | Promise<OperationDescriptor | undefined>;
  invoke: Operations["invoke"];
};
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
const operationNames = new Map([
  ["madarch_types", "graph.types"],
  ["madarch_search", "graph.search"],
  ["madarch_show", "graph.show"],
  ["madarch_text", "graph.text"],
  ["madarch_neighbors", "graph.neighbors"],
  ["madarch_impact", "graph.impact"],
  ["madarch_write", "graph.write"],
]);
export async function listTools(ops: McpOperations) {
  const tools = await Promise.all(
    [...operationNames].map(async ([name, operation]) => {
      const descriptor = await ops.describe(operation);
      const schema = descriptor?.inputSchema;
      if (!descriptor || !schema || (!("anyOf" in schema) && schema.type !== "object")) return undefined;
      return { name, description: descriptor.description, inputSchema: { ...schema, type: "object" as const } };
    }),
  );
  return { tools: tools.filter((tool) => tool !== undefined) };
}
function validateDescribeArgs(args: unknown): string {
  if (args === null || typeof args !== "object" || Array.isArray(args)) throw new Error("Invalid input");
  const keys = Object.keys(args);
  if (keys.length !== 1 || keys[0] !== "name") throw new Error("Invalid input");
  const opName: unknown = Reflect.get(args, "name");
  if (typeof opName !== "string" || opName.length < 1) throw new Error("Expected operation name");
  return opName;
}
const operationName = (name: string) => operationNames.get(name) ?? name;

export async function invokeTool(
  ops: McpOperations,
  name: string,
  args: Readonly<Record<string, unknown>> & { readonly name?: unknown; readonly input?: unknown },
  signal: AbortSignal,
): Promise<unknown> {
  if (name === "operations.list") return listOperations(ops, args);
  if (name !== "operations.describe" && name !== "operations.invoke")
    return ops.invoke(operationName(name), args, signal);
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
