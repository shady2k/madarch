import { graph, type OrderedEdge, type Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import { schema } from "./schema.ts";

type Data = Readonly<Record<string, unknown>>;
type RelType = "has-block" | "has-statement";
type Placement = NonNullable<OrderedEdge["placement"]>;
type ResolveScope = (c: OperationContext) => Scope;

const ID_RE = /^[a-z0-9][a-z0-9._:-]*$/;
const META_KEYS = ["note", "evidence", "validFrom", "verifiedAt", "commitSha", "producerId", "fillMode"] as const;
const LINK_KEYS = new Set(["requestId", "relationType", "fromId", "toId", "placement", ...META_KEYS]);
const MOVE_KEYS = new Set(["requestId", "relationType", "fromId", "toId", "placement", "expectedVersion"]);
const UNLINK_KEYS = new Set(["requestId", "relationType", "fromId", "toId"]);

const isRecord = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
const record = (v: unknown): Data => {
  if (!isRecord(v)) throw new Error("Expected object");
  return v;
};
const nonEmpty = (v: unknown, label: string): string => {
  if (typeof v !== "string" || !v.trim()) throw new Error(`Expected ${label}`);
  return v;
};
const checkId = (v: unknown, label: string): string => {
  const s = nonEmpty(v, label);
  if (!ID_RE.test(s)) throw new Error(`Invalid ${label}: ${s}`);
  return s;
};
const checkKeys = (input: Data, allowed: ReadonlySet<string>): void => {
  for (const key of Object.keys(input)) {
    if (key === "position") throw new Error("position is server-managed");
    if (!allowed.has(key)) throw new Error(`Unknown field: ${key}`);
  }
};
const parseRelType = (v: unknown): RelType => {
  const rel = nonEmpty(v, "relationType");
  if (rel !== "has-block" && rel !== "has-statement") throw new Error("Relation not permitted by entity schema");
  return rel;
};
function parsePlacement(raw: unknown): Placement {
  const p = record(raw);
  const at = p["at"];
  if (at === "first" || at === "last") {
    if (Object.keys(p).length !== 1) throw new Error("Invalid placement");
    return { at };
  }
  if (at === "before" || at === "after") {
    if (Object.keys(p).length !== 2) throw new Error("Invalid placement");
    return { at, edgeId: checkId(p["edgeId"], "edgeId") };
  }
  throw new Error("Invalid placement");
}
function parseExpectedVersion(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) throw new Error("Invalid expectedVersion");
  return raw;
}
function extractMetadata(input: Data): Readonly<Record<string, unknown>> | undefined {
  const meta: Record<string, unknown> = {};
  for (const key of META_KEYS) {
    if (!Object.hasOwn(input, key) || input[key] === undefined) continue;
    if (key === "note" && typeof input[key] !== "string") throw new Error("note must be a string");
    meta[key] = input[key];
  }
  return Object.keys(meta).length ? meta : undefined;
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
      if (!isRecord(res) || !isRecord(res["presentation"])) return;
      if (res["presentation"]["acceptsBlocks"] === true && typeof res["entityType"] === "string") {
        allowed.add(res["entityType"]);
      }
    }),
  );
  return allowed;
}
function makeAccepts(rel: RelType, allowedOwners: ReadonlySet<string>): OrderedEdge["accepts"] {
  if (rel === "has-statement") return (from, to) => from.entityType === "block" && to.entityType === "statement";
  return (from, to) => allowedOwners.has(from.entityType) && to.entityType === "block";
}
function optionalFields(action: OrderedEdge["action"], input: Data): Partial<OrderedEdge> {
  if (action === "move") {
    return {
      placement: parsePlacement(input["placement"]),
      expectedVersion: parseExpectedVersion(input["expectedVersion"]),
    };
  }
  if (action !== "link") return {};
  const placement = input["placement"] !== undefined ? parsePlacement(input["placement"]) : undefined;
  const metadata = extractMetadata(input);
  return { ...(placement ? { placement } : {}), ...(metadata ? { metadata } : {}) };
}
function buildOrdered(
  action: OrderedEdge["action"],
  input: Data,
  id: string,
  context: OperationContext,
  allowedOwners: ReadonlySet<string>,
): OrderedEdge {
  const relationType = parseRelType(input["relationType"]);
  return {
    id,
    fromId: checkId(input["fromId"], "fromId"),
    toId: checkId(input["toId"], "toId"),
    relationType,
    action,
    ...optionalFields(action, input),
    singleOwner: action === "link" && relationType === "has-block",
    canRead: makeCanRead(context),
    accepts: makeAccepts(relationType, allowedOwners),
  };
}
const allowedKeys = (action: OrderedEdge["action"]) =>
  action === "link" ? LINK_KEYS : action === "move" ? MOVE_KEYS : UNLINK_KEYS;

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
    inputSchema: { parse: (raw) => record(raw) },
    async handler(raw, context) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const signal = AbortSignal.any([ctx.signal, context.signal]);
      signal.throwIfAborted();
      const input = record(raw);
      checkKeys(input, allowedKeys(action));
      const requestId = nonEmpty(input["requestId"], "requestId");
      const relationType = parseRelType(input["relationType"]);
      const allowedOwners =
        relationType === "has-block" ? await resolveBlockOwners(context, signal) : new Set<string>();
      const id = await edgeId(relationType, checkId(input["fromId"], "fromId"), checkId(input["toId"], "toId"));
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
