import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import { apply, load, type Node, type RecordData, type Runtime, type Snapshot } from "./graph.ts";
import { entityId, keyOwner, keyRelation } from "./identity.ts";
import { changeRelation, touching } from "./relations.ts";
import { integer, record, schemaView, string, validateFields, type EntitySchema } from "./schema.ts";

type Access = Awaited<ReturnType<typeof load>>;
type Handler = (input: RecordData, access: Access, context: OperationContext) => unknown;

export type EntityQuery = (snapshot: Snapshot, id: string) => unknown;

function operation(
  runtime: Runtime,
  prefix: string,
  name: string,
  mode: "read" | "write",
  handler: Handler,
): OperationSpec {
  return {
    name: `${prefix}.${name}`,
    description: `${name} for ${prefix}`,
    permission: `${prefix}.${mode}`,
    inputSchema: { parse: (raw) => record(raw === undefined ? {} : raw) },
    mode,
    handler: async (raw, context) => handler(record(raw), await load(runtime, context), context),
  };
}

function typeNode(snapshot: Snapshot, schema: EntitySchema, id: string): Node | undefined {
  const node = snapshot.nodes.get(id);
  return node?.entityType === schema.prefix ? node : undefined;
}

function entityView(snapshot: Snapshot, schema: EntitySchema, id: string) {
  const entity = typeNode(snapshot, schema, id);
  return entity
    ? {
        entity,
        outgoing: touching(snapshot, id, "fromId"),
        incoming: touching(snapshot, id, "toId"),
      }
    : null;
}

function list(snapshot: Snapshot, schema: EntitySchema, input: RecordData, query?: string) {
  const offset = integer(input["offset"], 0, 0, 100000);
  const limit = integer(input["limit"], 100, 1, 500);
  const where = record(input["where"] ?? {});
  const items = [...snapshot.nodes.values()]
    .filter((node) => node.entityType === schema.prefix)
    .filter((node) => Object.entries(where).every(([field, value]) => Object.is(node[field], value)))
    .filter((node) => query === undefined || JSON.stringify(node).toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: items.slice(offset, offset + limit), total: items.length };
}

function metadata(runtime: Runtime, ctx: OperationContext) {
  return { updatedAt: runtime.now(), updatedBy: ctx.principal.id };
}

function identityOwner(schema: EntitySchema, snapshot: Snapshot, ownerId: unknown): string | undefined {
  const owner = ownerId === undefined ? undefined : string(ownerId);
  if (schema.keyEdge) return keyOwner(snapshot, schema.keyEdge, owner);
  if (owner !== undefined) throw new Error("Unexpected ownerId");
  return undefined;
}

async function ownerChange(
  schema: EntitySchema,
  id: string,
  owner: string | undefined,
  input: unknown,
  meta: ReturnType<typeof metadata>,
) {
  if (!schema.keyEdge || !owner) {
    if (input !== undefined) throw new Error("Unexpected ownerEvidence");
    return [];
  }
  const evidence = input === undefined ? null : string(input);
  const value = { ...(await keyRelation(schema.keyEdge, id, owner, meta)), evidence };
  return [{ kind: "edge", value }];
}

function createHandler(rt: Runtime, schema: EntitySchema): Handler {
  return async (input, access, context) => {
    const { requestId, ownerId, ownerEvidence, ...rawFields } = input;
    const fields = validateFields(schema, rawFields, false);
    const owner = identityOwner(schema, access.snapshot, ownerId);
    const id = await entityId(schema.prefix, [...schema.key.map((key) => fields[key]), owner ?? null]);
    if (access.snapshot.nodes.has(id)) throw new Error(`Entity already exists: ${id}`);
    const meta = metadata(rt, context);
    const entity = {
      ...fields,
      ...meta,
      id,
      entityType: schema.prefix,
      title: string(fields[schema.titleField]),
      createdAt: meta.updatedAt,
      version: 1,
    };
    const links = await ownerChange(schema, id, owner, ownerEvidence, meta);
    const changes = [{ kind: "node", value: entity }, ...links];
    return apply(rt.graph, access, string(requestId), changes, { entity });
  };
}

function updateHandler(rt: Runtime, schema: EntitySchema): Handler {
  return (input, access, context) => {
    const current = typeNode(access.snapshot, schema, string(input["id"]));
    if (!current) throw new Error("Entity not found");
    const fields = validateFields(schema, record(input["patch"]), true);
    const entity: Node = { ...current, ...fields, ...metadata(rt, context), version: Number(current["version"]) + 1 };
    const value = { ...entity, title: string(entity[schema.titleField]) };
    return apply(rt.graph, access, string(input["requestId"]), [{ kind: "node", value }], { entity: value });
  };
}

function relationHandler(rt: Runtime, schema: EntitySchema, active: boolean): Handler {
  return async (input, access, context) => {
    const relation = await changeRelation(schema, access.snapshot, input, metadata(rt, context), active);
    return apply(rt.graph, access, string(input["requestId"]), [{ kind: "edge", value: relation }], { relation });
  };
}

function collection(runtime: Runtime, schema: EntitySchema) {
  const prefix = schema.prefix;
  return {
    ...operation(runtime, prefix, "list", "read", (input, { snapshot }) => list(snapshot, schema, input)),
    collection: {
      space: "Entities",
      label: schema.menu,
      columns: [schema.titleField],
      detail: {
        operation: `${prefix}.get`,
        idField: "id",
        inputField: "id",
        entityField: "entity",
        titleField: "title",
        outgoingField: "outgoing",
        incomingField: "incoming",
      },
    },
  };
}

export function operationsFor(rt: Runtime, schema: EntitySchema, queries: Readonly<Record<string, EntityQuery>>) {
  const { prefix } = schema;
  const op = (name: string, mode: "read" | "write", handler: Handler) => operation(rt, prefix, name, mode, handler);
  return [
    {
      name: `${prefix}.schema`,
      description: `Describe ${prefix}`,
      permission: `${prefix}.read`,
      mode: "read",
      inputSchema: { parse: (raw: unknown) => record(raw ?? {}) },
      handler: () => Promise.resolve(schemaView(schema)),
    } satisfies OperationSpec,
    op("get", "read", (input, { snapshot }) => entityView(snapshot, schema, string(input["id"]))),
    collection(rt, schema),
    op("search", "read", (input, { snapshot }) => list(snapshot, schema, input, string(input["query"]))),
    op("create", "write", createHandler(rt, schema)),
    op("update", "write", updateHandler(rt, schema)),
    op("relation.link", "write", relationHandler(rt, schema, true)),
    op("relation.unlink", "write", relationHandler(rt, schema, false)),
    ...Object.entries(queries).map(([name, query]) =>
      op(name, "read", (input, { snapshot }) => query(snapshot, string(input["id"]))),
    ),
  ];
}
