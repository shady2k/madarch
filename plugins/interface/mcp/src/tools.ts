import { graphRow, graphValue, type GraphRow, type GraphValue } from "@madarch/contract-graph";
import { graphOperation } from "@madarch/contract-graph/operations";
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
  ["madarch_types", graphOperation.types.name],
  ["madarch_search", graphOperation.search.name],
  ["madarch_show", graphOperation.show.name],
  ["madarch_text", graphOperation.text.name],
  ["madarch_neighbors", graphOperation.neighbors.name],
  ["madarch_impact", graphOperation.impact.name],
  ["madarch_write", graphOperation.write.name],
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
function validateDescribeArgs(args: GraphRow): string {
  const keys = Object.keys(args);
  if (keys.length !== 1 || keys[0] !== "name") throw new Error("Invalid input");
  const opName = args.name;
  if (typeof opName !== "string" || opName.length < 1) throw new Error("Expected operation name");
  return opName;
}
const operationName = (name: string) => operationNames.get(name) ?? name;

async function invokeEnvelope(
  ops: McpOperations,
  args: GraphRow,
  signal: AbortSignal,
): Promise<GraphValue | undefined> {
  const checked = await checkInvoke(args);
  if (checked.issues) throw new Error("Invalid input");
  const { name, input } = graphRow.parse(checked.value);
  if (typeof name !== "string") throw new Error("Invalid input");
  return graphValue.optional().parse(await ops.invoke(name, input ?? {}, signal));
}

export async function invokeTool(
  ops: McpOperations,
  name: string,
  rawArgs: object,
  signal: AbortSignal,
): Promise<GraphValue | undefined> {
  const args = graphRow.parse(rawArgs);
  if (name === "operations.list") return graphValue.parse(await listOperations(ops, args));
  if (name !== "operations.describe" && name !== "operations.invoke")
    return graphValue.optional().parse(await ops.invoke(operationName(name), args, signal));
  if (name === "operations.invoke") return invokeEnvelope(ops, args, signal);
  const descriptor = await ops.describe(validateDescribeArgs(args));
  if (!descriptor) throw new Error("Operation not found");
  return graphValue.parse(descriptor);
}
