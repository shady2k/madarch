import { graph, type OrderedEdge, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import { placementInputs } from "./placement.operation-schemas.ts";
import { schema } from "./schema.ts";

type RelType = "has-block" | "has-statement";
type Placement = NonNullable<OrderedEdge["placement"]>;
type ResolveScope = (c: OperationContext) => Scope;

type LinkMetadata = {
  note?: string;
  evidence?:
    | string
    | {
        source: string;
        path: string;
        commitSha: string;
        digest: string;
        verifiedAt: string;
        lineStart: number;
        lineEnd: number;
      };
  validFrom?: string;
  verifiedAt?: string;
  commitSha?: string;
  producerId?: string;
  fillMode?: "deterministic" | "agent";
};
type Input = LinkMetadata & {
  requestId: string;
  relationType: RelType;
  fromId: string;
  toId: string;
  placement?: Placement;
  expectedVersion?: number;
};
const META_KEYS = ["note", "evidence", "validFrom", "verifiedAt", "commitSha", "producerId", "fillMode"] as const;
function extractMetadata(input: LinkMetadata) {
  const entries = META_KEYS.flatMap((key) => {
    const value = input[key];
    return Object.hasOwn(input, key) && value !== undefined ? [[key, value] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}
function blockOwnerType(schema: object): string | undefined {
  if (Array.isArray(schema) || !("entityType" in schema) || typeof schema.entityType !== "string") return;
  const presentation = "presentation" in schema ? schema.presentation : undefined;
  return presentation && typeof presentation === "object" && acceptsBlocks(presentation)
    ? schema.entityType
    : undefined;
}
function acceptsBlocks(presentation: object): boolean {
  return !Array.isArray(presentation) && "acceptsBlocks" in presentation && presentation.acceptsBlocks === true;
}
async function edgeId(rel: string, fromId: string, toId: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([rel, fromId, toId]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return `rel-${Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}
function makeCanRead(context: OperationContext): OrderedEdge["canRead"] {
  const describe = context.describeWorkspaceReads;
  return (node) =>
    typeof describe === "function" &&
    describe([`${node.entityType}.get`]).some((d) => d.name === `${node.entityType}.get`);
}
async function resolveBlockOwners(context: OperationContext, signal: AbortSignal): Promise<ReadonlySet<string>> {
  const describe = context.describeWorkspaceReads;
  const invoke = context.invoke;
  if (!describe || !invoke) return new Set();
  const reads = describe();
  const schemaOps = new Set(reads.filter((d) => d.name.endsWith(".schema")).map((d) => d.name));
  const allowed = new Set<string>();
  await Promise.all(
    [...schemaOps].map(async (opName) => {
      const res = await invoke(opName, {}, signal).catch(() => undefined);
      const type = res && typeof res === "object" ? blockOwnerType(res) : undefined;
      if (type !== undefined) allowed.add(type);
    }),
  );
  return allowed;
}
function makeAccepts(rel: RelType, allowedOwners: ReadonlySet<string>): OrderedEdge["accepts"] {
  if (rel === "has-statement") return (from, to) => from.entityType === "block" && to.entityType === "statement";
  return (from, to) => allowedOwners.has(from.entityType) && to.entityType === "block";
}
function optionalFields(action: OrderedEdge["action"], input: Input): Partial<OrderedEdge> {
  if (action === "unlink") return {};
  const { placement, expectedVersion } = input;
  const metadata = action === "link" ? extractMetadata(input) : undefined;
  return {
    ...(placement === undefined ? {} : { placement }),
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
    ...(metadata === undefined ? {} : { metadata }),
  };
}
function buildOrdered(
  action: OrderedEdge["action"],
  input: Input,
  id: string,
  context: OperationContext,
  allowedOwners: ReadonlySet<string>,
): OrderedEdge {
  const { relationType } = input;
  return {
    id,
    fromId: input.fromId,
    toId: input.toId,
    relationType,
    action,
    ...optionalFields(action, input),
    singleOwner: action === "link" && relationType === "has-block",
    canRead: makeCanRead(context),
    accepts: makeAccepts(relationType, allowedOwners),
  };
}
const PLACEMENT_TITLES: Readonly<Record<OrderedEdge["action"], readonly [string, string]>> = {
  link: ["Link block", "Привязка блока"],
  move: ["Move block", "Перемещение блока"],
  unlink: ["Unlink block", "Отвязка блока"],
};
function placementOp(ctx: PluginContext, resolveScope: ResolveScope, action: OrderedEdge["action"]): OperationSpec {
  const [en, ru] = PLACEMENT_TITLES[action];
  return {
    name: `block.relation.${action}`,
    description: `${action} ordered block relation`,
    locales: { en: { title: en }, ru: { title: ru } },
    permission: "block.write",
    entityKind: schema.kind,
    mode: "write",
    inputSchema: placementInputs[action],
    async handler(raw, context) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const signal = AbortSignal.any([ctx.signal, context.signal]);
      signal.throwIfAborted();
      const input = raw as Input;
      const { requestId, relationType } = input;
      const allowedOwners =
        relationType === "has-block" ? await resolveBlockOwners(context, signal) : new Set<string>();
      const id = await edgeId(relationType, input.fromId, input.toId);
      return backend.apply(resolveScope(context), requestId, [], signal, {
        ordered: buildOrdered(action, input, id, context, allowedOwners),
      });
    },
  };
}
export function createBlockPlacementOps(ctx: PluginContext, resolveScope: ResolveScope): OperationSpec[] {
  return [
    placementOp(ctx, resolveScope, "link"),
    placementOp(ctx, resolveScope, "move"),
    placementOp(ctx, resolveScope, "unlink"),
  ];
}
