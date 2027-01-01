import type { ObjectRef, ViewSpec } from "@madarch/contract-object";
import { graph, type Scope } from "@madarch/contract-graph";
import {
  defineOperation,
  operationActor,
  type OperationContext,
  type OperationDescriptor,
  type OperationSpec,
} from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import { entityId, readRowSetText as nonEmpty, readSnapshot, safeApply } from "@madarch/entity-runtime";
import { z } from "zod";
import { defaultsInput } from "./defaults.operation-schemas.ts";
import { schema } from "./schema.ts";

type ResolveScope = (c: OperationContext) => Scope;

const SKIP_OWNERS = new Set(["data-collection", "data-query", "saved-view", "block"]);

export async function isDefaultQuery(key: string | undefined, id: string | undefined, desc: OperationDescriptor) {
  return Boolean(
    key &&
    desc.collection?.detail &&
    !SKIP_OWNERS.has(desc.owner) &&
    key.endsWith(`:${desc.owner}`) &&
    id === (await entityId(schema.prefix, [key, null])),
  );
}

const optionalText = z.string().trim().min(1).optional().catch(undefined);
const defaultOptions = z.object({ space: optionalText, requestId: optionalText }).catch({});
const translationSettings = z.object({ contentLanguage: optionalText });
const savedViews = z.object({
  views: z.array(
    z
      .object({ isDefault: z.literal(true) })
      .nullable()
      .catch(null),
  ),
});

const readTranslationLanguage = defineOperation<Record<string, never>, string | undefined>(
  "workspace.translation-settings",
  (raw) => translationSettings.safeParse(raw).data?.contentLanguage,
);
const hasDefaultSavedView = defineOperation<{ source: ObjectRef }, boolean | undefined>(
  "saved-view.list-for-source",
  (raw) =>
    raw === undefined ? undefined : Boolean(savedViews.safeParse(raw).data?.views.some((view) => view !== null)),
);
const saveDefaultView = defineOperation<
  {
    requestId: string;
    source: ObjectRef;
    key: string;
    title: string;
    isDefault: true;
    settings: ViewSpec;
  },
  undefined
>("saved-view.save", () => undefined);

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
    isDefault: true,
    version: 1,
    createdAt: now,
    updatedAt: now,
    updatedBy: actor,
  };
}

async function workspaceContentLanguage(context: OperationContext, signal: AbortSignal): Promise<string> {
  const invoke = context.scopedInvoke ?? context.invoke;
  const language = invoke
    ? await readTranslationLanguage.call({ invoke }, {}, signal).catch(() => undefined)
    : undefined;
  signal.throwIfAborted();
  return language ?? "en";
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
  if (existing?.entityType === "data-query") {
    if (existing["isDefault"] !== true) {
      const marked = { ...existing, isDefault: true, updatedAt: now, updatedBy: actor };
      await safeApply(backend, scope, `${requestId}:${desc.owner}:default`, [{ kind: "node", value: marked }], signal);
    }
    return { id, created: false, title };
  }
  const node = buildDefaultQueryNode(id, key, title, desc, now, actor);
  const receipt = await safeApply(
    backend,
    scope,
    `${requestId}:${desc.owner}`,
    [{ kind: "node", value: node }],
    signal,
  );
  if (receipt.outcome !== "committed") {
    const codes = receipt.gaps?.map((gap) => gap.code).join(", ");
    throw new Error(`Failed to create default query ${key}: ${receipt.outcome}${codes ? ` (${codes})` : ""}`);
  }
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
  const source = { entityKind: schema.kind, id: queryId };
  const exists = await hasDefaultSavedView.call({ invoke }, { source }, signal).catch(() => undefined);
  if (exists !== false) return;
  await saveDefaultView
    .call(
      { invoke },
      {
        requestId: `${requestId}:sv:${owner}`,
        source,
        key: `${space}:${owner}:default`,
        title,
        isDefault: true,
        settings: { display: "table", density: "normal" },
      },
      signal,
    )
    .catch(() => undefined);
}

async function ensureDefaults(
  ctx: PluginContext,
  resolveScope: ResolveScope,
  now: () => string,
  options: z.output<typeof defaultOptions>,
  context: OperationContext,
) {
  const signal = AbortSignal.any([ctx.signal, context.signal]);
  signal.throwIfAborted();
  const { space = "workspace", requestId = `qdef-${crypto.randomUUID()}` } = options;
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
    eventPurpose: "system-initialization",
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
    handler: (raw, context) => ensureDefaults(ctx, resolveScope, now, defaultOptions.parse(raw), context),
  };
}
