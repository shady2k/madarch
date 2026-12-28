import { graph, type Scope } from "@madarch/contract-graph";
import {
  operationActor,
  type OperationContext,
  type OperationDescriptor,
  type OperationSpec,
} from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import { entityId, readSnapshot, safeApply } from "@madarch/entity-runtime";
import { isRec, nonEmpty } from "./eval.ts";
import { defaultsInput } from "./defaults.operation-schemas.ts";
import { schema } from "./schema.ts";

type ResolveScope = (c: OperationContext) => Scope;

const SKIP_OWNERS = new Set(["data-collection", "data-query", "saved-view", "block"]);

export async function isDefaultQuery(node: Readonly<Record<string, unknown>>, desc: OperationDescriptor) {
  const key = nonEmpty(node["slug"]);
  return Boolean(
    key &&
    desc.collection?.detail &&
    !SKIP_OWNERS.has(desc.owner) &&
    key.endsWith(`:${desc.owner}`) &&
    node["id"] === (await entityId(schema.prefix, [key, null])),
  );
}

function parseDefaultsInput(raw: unknown) {
  const obj = isRec(raw) ? raw : {};
  const space = nonEmpty(obj["space"]) ?? "workspace";
  const requestId = nonEmpty(obj["requestId"]) ?? `qdef-${crypto.randomUUID()}`;
  return { space, requestId };
}

function buildDefaultQueryNode(
  id: string,
  key: string,
  title: string,
  desc: OperationDescriptor,
  now: string,
  actor: string,
) {
  return {
    id,
    entityType: "data-query",
    slug: key,
    title,
    sourceOperation: desc.name,
    sourceKind: desc.entityKind ?? desc.owner,
    version: 1,
    createdAt: now,
    updatedAt: now,
    updatedBy: actor,
  };
}

async function workspaceContentLanguage(context: OperationContext, signal: AbortSignal): Promise<string> {
  const invoke = context.scopedInvoke ?? context.invoke;
  const settings = await invoke?.("workspace.translation-settings", {}, signal).catch(() => undefined);
  signal.throwIfAborted();
  return (isRec(settings) ? nonEmpty(settings["contentLanguage"]) : undefined) ?? "en";
}

function defaultTitle(desc: OperationDescriptor, language: string): string {
  const collection = desc.collection;
  if (!collection) return desc.owner;
  const { locales, label: fallback } = collection;
  if (!locales) return fallback;
  const key = locales["en"]?.["label"] ? "label" : "menu";
  for (const code of [language, language.slice(0, (language + "-").indexOf("-"))]) {
    const title = nonEmpty(locales[code]?.[key]);
    if (title) return title;
  }
  return fallback;
}

async function ensureOneQuery(
  ctx: PluginContext,
  scope: Scope,
  desc: OperationDescriptor,
  space: string,
  language: string,
  requestId: string,
  now: string,
  actor: string,
  signal: AbortSignal,
): Promise<{ readonly id: string; readonly created: boolean; readonly title: string }> {
  const backend = ctx.get(graph);
  if (!backend) throw new Error("Missing graph");
  const key = `${space}:${desc.owner}`;
  const id = await entityId(schema.prefix, [key, null]);
  const existing = (await readSnapshot(backend, scope, signal, 50, { ids: [`node:${id}`] })).nodes.get(id);
  const title = defaultTitle(desc, language);
  if (existing?.entityType === "data-query") return { id, created: false, title };
  const node = buildDefaultQueryNode(id, key, title, desc, now, actor);
  await safeApply(backend, scope, `${requestId}:${desc.owner}`, [{ kind: "node", value: node }], signal);
  return { id, created: true, title };
}

async function maybeEnsureDefaultView(
  context: OperationContext,
  queryId: string,
  title: string,
  space: string,
  owner: string,
  requestId: string,
  signal: AbortSignal,
): Promise<void> {
  const invoke = context.scopedInvoke ?? context.invoke;
  if (!invoke) return;
  const saved = await invoke(
    "saved-view.list-for-source",
    { source: { entityKind: schema.kind, id: queryId } },
    signal,
  ).catch(() => undefined);
  if (saved === undefined) return;
  if (
    isRec(saved) &&
    Array.isArray(saved["views"]) &&
    saved["views"].some((view: unknown) => isRec(view) && view["isDefault"] === true)
  )
    return;
  await invoke(
    "saved-view.save",
    {
      requestId: `${requestId}:sv:${owner}`,
      source: { entityKind: schema.kind, id: queryId },
      key: `${space}:${owner}:default`,
      title,
      isDefault: true,
      settings: { display: "table", density: "normal" },
    },
    signal,
  ).catch(() => undefined);
}

async function ensureDefaults(
  ctx: PluginContext,
  resolveScope: ResolveScope,
  now: () => string,
  raw: unknown,
  context: OperationContext,
) {
  const signal = AbortSignal.any([ctx.signal, context.signal]);
  signal.throwIfAborted();
  const { space, requestId } = parseDefaultsInput(raw);
  const reads = context.describeWorkspaceReads?.() ?? [];
  const sources = reads.filter((d) => d.collection?.detail !== undefined && !SKIP_OWNERS.has(d.owner));
  const scope = resolveScope(context);
  const language = await workspaceContentLanguage(context, signal);
  const ts = now();
  const queries: { readonly id: string; readonly owner: string; readonly created: boolean }[] = [];
  for (const desc of sources) {
    const res = await ensureOneQuery(ctx, scope, desc, space, language, requestId, ts, operationActor(context), signal);
    await maybeEnsureDefaultView(context, res.id, res.title, space, desc.owner, requestId, signal);
    queries.push({ id: res.id, owner: desc.owner, created: res.created });
  }
  return { queries };
}

export function createEnsureDefaultsOp(
  ctx: PluginContext,
  resolveScope: ResolveScope,
  now: () => string,
): OperationSpec {
  return {
    name: "data-query.ensure-defaults",
    description: "Idempotently create default queries and saved views for active entity sources",
    locales: {
      en: { title: "Initialize default queries and views" },
      ru: { title: "Инициализация запросов и представлений по умолчанию" },
    },
    permission: "data-query.write",
    entityKind: schema.kind,
    mode: "write",
    scope: "workspace",
    inputSchema: defaultsInput,
    handler: (raw, context) => ensureDefaults(ctx, resolveScope, now, raw, context),
  };
}
