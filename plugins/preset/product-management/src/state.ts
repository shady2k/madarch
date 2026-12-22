import { presentation, t } from "./messages.ts";
import type { Change, Graph, Scope } from "@madarch/contract-graph";
import type { OperationContext, OperationSpec } from "@madarch/contract-operations";
import { PRODUCT_MANAGEMENT_PRESET } from "./preset.ts";
import {
  STATE_ID,
  applySchema,
  configureSchema,
  emptySchema,
  isObj,
  mergeSettings,
  type TemplateSettings,
  type TemplateStateNode,
} from "./schema.ts";
export { emptySchema };

export interface TemplateRuntime {
  readonly backend: Graph;
  readonly resolveScope: (context: OperationContext) => Scope;
  readonly lifecycle: AbortSignal;
  readonly assertActive: () => void;
  readonly maxPages: number;
  readonly pageSize: number;
  readonly now: () => string;
}

const OUTCOMES = new Set<string>(["rolled_back", "committed", "unknown"]);

function asStateNode(item: unknown): TemplateStateNode | undefined {
  if (!isObj(item) || item["kind"] !== "node" || !isObj(item["value"])) return undefined;
  const v = item["value"];
  if (v["id"] !== STATE_ID || v["entityType"] !== "workspace.template") return undefined;
  return v as unknown as TemplateStateNode;
}

function pickLatest(current: TemplateStateNode | null, items: readonly unknown[]): TemplateStateNode | null {
  let latest = current;
  for (const item of items) {
    const node = asStateNode(item);
    if (node && (!latest || node.version >= latest.version)) latest = node;
  }
  return latest;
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
    latest = pickLatest(latest, page.items);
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
  const changes: readonly Change[] = [{ kind: "node", value: node }];
  try {
    const res = await rt.backend.apply(scope, requestId, changes, signal);
    if (OUTCOMES.has(res.outcome)) return Object.freeze({ outcome: res.outcome });
  } catch {
    // Transport error leaves outcome ambiguous.
  }
  return Object.freeze({ outcome: "unknown" as const });
}

function resolveAccess(rt: TemplateRuntime, ctx: OperationContext) {
  rt.assertActive();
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
    permission: "template.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: async (_raw, ctx) => {
      const { scope, signal } = resolveAccess(rt, ctx);
      const state = await readState(rt, scope, signal);
      return Object.freeze({
        applied: state !== null,
        state,
        preset: Object.freeze({
          id: PRODUCT_MANAGEMENT_PRESET.id,
          title: PRODUCT_MANAGEMENT_PRESET.title,
          description: PRODUCT_MANAGEMENT_PRESET.description,
          views: PRODUCT_MANAGEMENT_PRESET.views,
          defaultSettings: PRODUCT_MANAGEMENT_PRESET.defaultSettings,
          presentation,
        }),
        sections: PRODUCT_MANAGEMENT_PRESET.sections,
      });
    },
  };
}

export function applyOp(rt: TemplateRuntime): OperationSpec {
  return {
    name: "template.apply",
    description: t("idempotently-apply-the-product-management-template-without-demo-records"),
    permission: "template.write",
    inputSchema: applySchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const { scope, signal } = resolveAccess(rt, ctx);
      const existing = await readState(rt, scope, signal);
      if (existing) return Object.freeze({ outcome: "already_applied" as const, applied: false, state: existing });
      const { requestId, settings: patch } = raw as { requestId: string; settings: Partial<TemplateSettings> };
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
        appliedBy: ctx.principal.id,
        updatedAt: now,
        updatedBy: ctx.principal.id,
        version: 1,
      });
      const res = await safeApply(rt, scope, requestId, node, signal);
      return res.outcome === "committed"
        ? Object.freeze({ outcome: res.outcome, applied: true, state: node })
        : Object.freeze({ outcome: res.outcome, applied: false, state: null });
    },
  };
}

export function configureOp(rt: TemplateRuntime): OperationSpec {
  return {
    name: "template.configure",
    description: t("update-workspace-template-settings-while-preserving-existing-records-and-applied-state"),
    permission: "template.write",
    inputSchema: configureSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const { scope, signal } = resolveAccess(rt, ctx);
      const existing = await readState(rt, scope, signal);
      if (!existing) throw new Error("Template is not applied");
      const { requestId, settings: patch } = raw as { requestId: string; settings: Partial<TemplateSettings> };
      const settings = mergeSettings(existing.settings, patch);
      const node: TemplateStateNode = Object.freeze({
        ...existing,
        title: settings.title,
        description: settings.description,
        settings,
        updatedAt: rt.now(),
        updatedBy: ctx.principal.id,
        version: existing.version + 1,
      });
      const res = await safeApply(rt, scope, requestId, node, signal);
      return res.outcome === "committed"
        ? Object.freeze({ outcome: res.outcome, state: node })
        : Object.freeze({ outcome: res.outcome, state: existing });
    },
  };
}
