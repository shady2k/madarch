import { graph, type Graph, type Scope } from "@madarch/contract-graph";
import type { ObjectRef } from "@madarch/contract-object";
import { operationActor, type OperationContext, type OperationSpec } from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import { entityId, readSnapshot, safeApply, type Node } from "@madarch/entity-runtime";
import { listInput, saveInput } from "./view.operation-schemas.ts";
import { schema } from "./schema.ts";
import { decodeView, normalizeSource, normalizeSaveInput, verifySourceRead } from "./view-parse.ts";

type ResolveScope = (c: OperationContext) => Scope;

function compareViews(a: ReturnType<typeof decodeView>, b: ReturnType<typeof decodeView>): number {
  return a.isDefault !== b.isDefault ? (a.isDefault ? -1 : 1) : a.title.localeCompare(b.title);
}

async function updateExistingView(
  backend: Graph,
  scope: Scope,
  input: ReturnType<typeof normalizeSaveInput>,
  now: string,
  actor: string,
  signal: AbortSignal,
) {
  const targetId = input.id;
  if (!targetId) throw new Error("Missing id");
  const current = (await readSnapshot(backend, scope, signal, 50, { ids: [`node:${targetId}`] })).nodes.get(targetId);
  if (!current || current.entityType !== "saved-view") throw new Error("Saved view not found");
  const version = typeof current["version"] === "number" ? current["version"] : 1;
  if (input.expectedVersion !== undefined && version !== input.expectedVersion) throw new Error("Version conflict");
  const next = {
    ...current,
    title: input.title,
    settingsJson: JSON.stringify(input.settings),
    isDefault: input.isDefault,
    version: version + 1,
    updatedAt: now,
    updatedBy: actor,
  };
  await safeApply(backend, scope, input.requestId, [{ kind: "node", value: next }], signal);
  return { view: decodeView(next as Node), created: false };
}

async function createView(
  backend: Graph,
  scope: Scope,
  input: ReturnType<typeof normalizeSaveInput>,
  now: string,
  actor: string,
  signal: AbortSignal,
) {
  const key = input.key ?? `${input.source.entityKind}:${input.source.id}:${input.title.toLowerCase()}`;
  const id = await entityId(schema.prefix, [key, null]);
  const existing = (await readSnapshot(backend, scope, signal, 50, { ids: [`node:${id}`] })).nodes.get(id);
  if (existing && existing.entityType === "saved-view") {
    if (input.key) return { view: decodeView(existing), created: false };
    throw new Error("Saved view already exists");
  }
  const node = {
    id,
    entityType: "saved-view",
    slug: key,
    title: input.title,
    sourceKind: input.source.entityKind,
    ownerRefId: input.source.id,
    settingsJson: JSON.stringify(input.settings),
    isDefault: input.isDefault,
    version: 1,
    createdAt: now,
    updatedAt: now,
    updatedBy: actor,
  };
  await safeApply(backend, scope, input.requestId, [{ kind: "node", value: node }], signal);
  return { view: decodeView(node as Node), created: true };
}

const isSourceMatch = (n: Node, src: ObjectRef) =>
  n.entityType === "saved-view" && n["sourceKind"] === src.entityKind && n["ownerRefId"] === src.id;

function listForSourceOp(ctx: PluginContext, resolveScope: ResolveScope): OperationSpec {
  return {
    name: "saved-view.list-for-source",
    description: "List saved views attached to a collection or query source",
    locales: { en: { title: "List saved views" }, ru: { title: "Список сохранённых представлений" } },
    permission: "saved-view.read",
    entityKind: schema.kind,
    mode: "read",
    scope: "workspace",
    objectRole: "views",
    inputSchema: listInput,
    async handler(raw, context) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const signal = AbortSignal.any([ctx.signal, context.signal]);
      signal.throwIfAborted();
      const source = normalizeSource((raw as { source: ObjectRef }).source);
      await verifySourceRead(source, context, signal);
      const snap = await readSnapshot(backend, resolveScope(context), signal, 50, {
        nodeType: "saved-view",
        limit: 200,
      });
      return {
        views: [...snap.nodes.values()]
          .filter((n) => isSourceMatch(n, source))
          .map(decodeView)
          .sort(compareViews),
      };
    },
  };
}

function saveViewOp(ctx: PluginContext, resolveScope: ResolveScope, now: () => string): OperationSpec {
  return {
    name: "saved-view.save",
    description: "Create or update a saved view with optimistic version check",
    locales: { en: { title: "Save view" }, ru: { title: "Сохранение представления" } },
    permission: "saved-view.write",
    entityKind: schema.kind,
    mode: "write",
    scope: "workspace",
    objectRole: "save-view",
    inputSchema: saveInput,
    async handler(raw, context) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph");
      const signal = AbortSignal.any([ctx.signal, context.signal]);
      signal.throwIfAborted();
      const input = normalizeSaveInput(raw as Parameters<typeof normalizeSaveInput>[0]);
      await verifySourceRead(input.source, context, signal);
      const scope = resolveScope(context);
      return input.id
        ? updateExistingView(backend, scope, input, now(), operationActor(context), signal)
        : createView(backend, scope, input, now(), operationActor(context), signal);
    },
  };
}

export function createSavedViewOps(ctx: PluginContext, resolveScope: ResolveScope, now: () => string): OperationSpec[] {
  return [listForSourceOp(ctx, resolveScope), saveViewOp(ctx, resolveScope, now)];
}
