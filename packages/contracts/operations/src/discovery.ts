import type { OperationDescriptor } from "./index.ts";

const nonempty = { type: "string", minLength: 1 } as const;
const defaultLimit = 50;
const maxLimit = 100;
export const operationListSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    query: nonempty,
    prefix: nonempty,
    type: nonempty,
    mode: { type: "string", enum: ["read", "write"] as string[] },
    limit: { type: "integer", minimum: 1, maximum: maxLimit, default: defaultLimit },
    cursor: nonempty,
  },
} as const;

type MaybePromise<T> = T | Promise<T>;
type Discovery = {
  describeAll?(): MaybePromise<readonly OperationDescriptor[]>;
  list(): MaybePromise<readonly string[]>;
  describe(name: string): MaybePromise<OperationDescriptor | undefined>;
};

type DiscoveryValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly DiscoveryValue[]
  | { readonly [key: string]: DiscoveryValue };
type DiscoveryInput = Readonly<Record<string, DiscoveryValue>>;
type Filters = { query?: string; prefix?: string; type?: string; mode?: string; cursor?: string };
function assertField(name: string, value: DiscoveryValue) {
  if (!Object.hasOwn(operationListSchema.properties, name)) throw new Error("Invalid input");
  if (name === "limit") return;
  if (typeof value !== "string" || !value.length) throw new Error("Invalid input");
  if (name === "mode" && !operationListSchema.properties.mode.enum.includes(value)) throw new Error("Invalid input");
}
function parse(input: DiscoveryInput) {
  for (const [name, value] of Object.entries(input)) assertField(name, value);
  const limit = Object.hasOwn(input, "limit") ? input.limit : defaultLimit;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > maxLimit)
    throw new Error("Invalid input");
  return { filters: input as Filters, limit };
}
function matchesTypeAndMode(name: string, filter: Filters, descriptor?: OperationDescriptor) {
  if (filter.mode && descriptor?.mode !== filter.mode) return false;
  return !filter.type || (descriptor?.entityKind ?? name.split(".")[0]) === filter.type;
}
function matchesQuery(name: string, raw?: string, descriptor?: OperationDescriptor) {
  if (!raw) return true;
  const query = raw.toLowerCase();
  return name.toLowerCase().includes(query) || descriptor?.description.toLowerCase().includes(query);
}
async function discovery(ops: Discovery, filters: Filters) {
  const needsMetadata = Boolean(filters.query || filters.type || filters.mode);
  const descriptors = needsMetadata ? await ops.describeAll?.() : undefined;
  if (descriptors) {
    const byName = new Map(descriptors.map((item) => [item.name, item]));
    return { names: [...byName.keys()], describe: (name: string) => Promise.resolve(byName.get(name)) };
  }
  return {
    names: [...(await ops.list())],
    describe: (name: string) => Promise.resolve(needsMetadata ? ops.describe(name) : undefined),
  };
}
function afterCursor(name: string, { prefix = "", cursor = "" }: Filters) {
  return name > cursor && name.startsWith(prefix);
}
export async function listOperations(ops: Discovery, input: DiscoveryInput) {
  const { filters, limit } = parse(input);
  const { names, describe } = await discovery(ops, filters);
  const operations: string[] = [];
  for (const name of names.sort()) {
    if (!afterCursor(name, filters)) continue;
    const descriptor = await describe(name);
    if (!matchesTypeAndMode(name, filters, descriptor) || !matchesQuery(name, filters.query, descriptor)) continue;
    if (operations.length === limit) return { operations, cursor: operations.at(-1) };
    operations.push(name);
  }
  return { operations };
}
