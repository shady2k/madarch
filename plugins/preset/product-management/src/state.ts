import { templateConfigureOperation } from "@madarch/contract-workspace-state";
import { presentation, t } from "./messages.ts";
import { graphRow, type Graph, type GraphRow, type Page, type Scope } from "@madarch/contract-graph";
import { operationActor, type OperationContext, type OperationSpec } from "@madarch/contract-operations";
import { PRODUCT_MANAGEMENT_PRESET } from "./preset.ts";
import { STATE_ID, mergeSettings, type TemplateStateNode, schemas } from "./schema.ts";
import { applySchema, configureSchema, emptySchema } from "./template.operation-schemas.ts";
export interface TemplateRuntime {
  readonly backend: Graph;
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly lifecycle: AbortSignal;
  readonly maxPages: number;
  readonly pageSize: number;
  readonly now: () => string;
}

const isStateNode = (v: GraphRow): v is GraphRow & TemplateStateNode =>
  v["id"] === STATE_ID && v["entityType"] === "workspace.template" && typeof v["version"] === "number";
function asStateNode(item: Page["items"][number]): TemplateStateNode | undefined {
  const row = graphRow.safeParse(item).data;
  if (row?.kind !== "node") return undefined;
  const v = graphRow.safeParse(row.value).data;
  return v && isStateNode(v) ? v : undefined;
}
function latestState(latest: TemplateStateNode | null, item: Page["items"][number]): TemplateStateNode | null {
  const node = asStateNode(item);
  return node && (!latest || node.version >= latest.version) ? node : latest;
}
async function readState(rt: TemplateRuntime, scope: Scope, signal: AbortSignal): Promise<TemplateStateNode | null> {
  let latest: TemplateStateNode | null = null;
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let i = 0; i < rt.maxPages; i++) {
    signal.throwIfAborted();
    const page = await rt.backend.read(
      scope,
      { nodeType: "workspace.template", limit: rt.pageSize, ...(cursor ? { cursor } : {}) },
      signal,
    );
    latest = page.items.reduce(latestState, latest);
    if (page.cursor === undefined || seen.has(page.cursor)) return latest;
    seen.add(page.cursor);
    cursor = page.cursor;
  }
  throw new Error("Graph pagination limit exceeded");
}
async function safeApply(
  rt: TemplateRuntime,
  scope: Scope,
  requestId: string,
  node: TemplateStateNode,
  signal: AbortSignal,
) {
  try {
    return (
      await rt.backend.apply(
        scope,
        requestId,
        [{ kind: "node", value: { ...node, id: STATE_ID, entityType: "workspace.template" } }],
        signal,
      )
    ).outcome;
  } catch {
    return "unknown" as const;
  }
}
function resolveAccess(rt: TemplateRuntime, ctx: OperationContext) {
  const signal = AbortSignal.any([rt.lifecycle, ctx.signal]);
  signal.throwIfAborted();
  const scope = rt.resolveScope(ctx);
  if (!scope.graphId || !scope.subject || !scope.revision) throw new Error("Forbidden");
  return { scope, signal };
}
export function stateOp(rt: TemplateRuntime): OperationSpec {
  return {
    name: "template.state",
    description: t("read-the-applied-workspace-template-state-and-settings"),
    locales: { en: { title: "Read template state" }, ru: { title: "Чтение состояния шаблона" } },
    permission: "template.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: async (_raw, ctx) => {
      const { scope, signal } = resolveAccess(rt, ctx);
      const state = await readState(rt, scope, signal);
      const { id, title, description, views, defaultSettings, sections } = PRODUCT_MANAGEMENT_PRESET;
      return Object.freeze({
        applied: state !== null,
        state,
        preset: Object.freeze({ id, title, description, views, defaultSettings, presentation }),
        sections,
      });
    },
  };
}
export function applyOp(rt: TemplateRuntime): OperationSpec {
  return {
    name: "template.apply",
    description: t("idempotently-apply-the-product-management-template-without-demo-records"),
    locales: { en: { title: "Apply template" }, ru: { title: "Применение шаблона" } },
    permission: "template.write",
    inputSchema: applySchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const { scope, signal } = resolveAccess(rt, ctx);
      const existing = await readState(rt, scope, signal);
      if (existing) return Object.freeze({ outcome: "already_applied" as const, applied: false, state: existing });
      const { requestId, settings: patch } = schemas.apply.parse(graphRow.parse(raw));
      const settings = mergeSettings(PRODUCT_MANAGEMENT_PRESET.defaultSettings, patch);
      const now = rt.now();
      const node: TemplateStateNode = Object.freeze({
        id: STATE_ID,
        entityType: "workspace.template",
        templateId: PRODUCT_MANAGEMENT_PRESET.id,
        title: settings.title,
        description: settings.description,
        settings,
        appliedAt: now,
        appliedBy: operationActor(ctx),
        updatedAt: now,
        updatedBy: operationActor(ctx),
        version: 1,
      });
      const outcome = await safeApply(rt, scope, requestId, node, signal);
      const applied = outcome === "committed";
      return Object.freeze({ outcome, applied, state: applied ? node : null });
    },
  };
}
export function configureOp(rt: TemplateRuntime): OperationSpec {
  return {
    name: templateConfigureOperation.name,
    description: t("update-workspace-template-settings-while-preserving-existing-records-and-applied-state"),
    locales: { en: { title: "Configure template" }, ru: { title: "Настройка шаблона" } },
    permission: "template.write",
    inputSchema: configureSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const { scope, signal } = resolveAccess(rt, ctx);
      const existing = await readState(rt, scope, signal);
      if (!existing) throw new Error("Template is not applied");
      const { requestId, settings: patch } = schemas.configure.parse(graphRow.parse(raw));
      const settings = mergeSettings(existing.settings, patch);
      const node: TemplateStateNode = Object.freeze({
        ...existing,
        title: settings.title,
        description: settings.description,
        settings,
        updatedAt: rt.now(),
        updatedBy: operationActor(ctx),
        version: existing.version + 1,
      });
      const outcome = await safeApply(rt, scope, requestId, node, signal);
      return Object.freeze({ outcome, state: outcome === "committed" ? node : existing });
    },
  };
}
