import { t } from "./messages.ts";
import { useEffect, useState, type ReactElement } from "react";
import {
  record,
  type UiChoiceMenuOption,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiSpaceSwitcherProps,
} from "@madarch/contract-ui";

function strProp(raw: UiSpaceSwitcherProps, key: "label" | "allLabel" | "selected", fallback: string): string {
  const value = raw[key];
  return typeof value === "string" && value.trim() ? value : fallback;
}

function fromItems(value: unknown): string[] {
  const items: unknown = record(value)?.items ?? value;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    const raw = typeof item === "string" ? item : record(item)?.space;
    return typeof raw === "string" && raw.trim() ? [raw.trim()] : [];
  });
}

function resolveSpaces(ctx: UiComponentContext, raw: UiSpaceSwitcherProps): string[] {
  const list = Array.isArray(raw.spaces)
    ? fromItems(raw.spaces)
    : ctx.data !== undefined
      ? fromItems(ctx.data)
      : ctx.operations.flatMap((op) => (op.collection?.space ? [op.collection.space] : []));
  return [...new Set(list)];
}

function readWorkspaceName(value: unknown): string | undefined {
  const name = record(record(value)?.workspace)?.name;
  if (typeof name !== "string") return undefined;
  const trimmed = name.trim();
  return trimmed || undefined;
}

type WorkspaceCache = WeakMap<UiComponentContext["invoke"], Promise<string | undefined>>;
const workspaceByOps = new WeakMap<UiComponentContext["operations"], WorkspaceCache>();

function fetchWorkspaceName(
  operations: UiComponentContext["operations"],
  invoke: UiComponentContext["invoke"],
  signal: AbortSignal,
): Promise<string | undefined> {
  let byInvoke = workspaceByOps.get(operations);
  if (!byInvoke) {
    byInvoke = new WeakMap();
    workspaceByOps.set(operations, byInvoke);
  }
  let pending = byInvoke.get(invoke);
  if (!pending) {
    const cache = byInvoke;
    pending = invoke("workspace.current", {}, signal)
      .then(readWorkspaceName)
      .catch(() => {
        cache.delete(invoke);
        return undefined;
      });
    byInvoke.set(invoke, pending);
  }
  return pending;
}

function useWorkspaceName(context: UiComponentContext): string | undefined {
  const { operations, invoke, signal } = context;
  const [result, setResult] = useState<{ operations: UiComponentContext["operations"]; name?: string }>();
  const hasOp = operations.some((op) => op.name === "workspace.current");

  useEffect(() => {
    if (!hasOp) return;
    let active = true;
    void fetchWorkspaceName(operations, invoke, signal).then((name) => {
      if (active) setResult(name ? { operations, name } : { operations });
    });
    return () => {
      active = false;
    };
  }, [hasOp, operations, invoke, signal]);

  return hasOp && result?.operations === operations ? result.name : undefined;
}

interface WorkspaceItem {
  readonly id: string;
  readonly name: string;
}

const WS_PREFIX = "__ws:";
const MANAGE_WORKSPACES_VALUE = "__manage_workspaces";

function readWorkspaceList(value: unknown): { readonly activeId?: string; readonly items: readonly WorkspaceItem[] } {
  const data = record(value);
  const rawList = Array.isArray(data?.workspaces) ? data.workspaces : [];
  const items = rawList.flatMap((entry) => {
    const rec = record(entry);
    const id = typeof rec?.id === "string" && rec.id.trim() ? rec.id.trim() : undefined;
    if (!id) return [];
    const name = typeof rec?.name === "string" && rec.name.trim() ? rec.name.trim() : id;
    return [{ id, name }];
  });
  const activeId =
    typeof data?.activeWorkspaceId === "string" && data.activeWorkspaceId.trim()
      ? data.activeWorkspaceId.trim()
      : undefined;
  return { ...(activeId ? { activeId } : {}), items };
}

type WsListData = { readonly activeId?: string; readonly items: readonly WorkspaceItem[] };
const wsListByOps = new WeakMap<
  UiComponentContext["operations"],
  WeakMap<UiComponentContext["invoke"], Promise<WsListData>>
>();

function fetchWorkspaceList(context: UiComponentContext): Promise<WsListData> {
  const { operations, invoke, signal } = context;
  let byInvoke = wsListByOps.get(operations);
  if (!byInvoke) wsListByOps.set(operations, (byInvoke = new WeakMap()));
  let pending = byInvoke.get(invoke);
  if (!pending) {
    const cache = byInvoke;
    pending = invoke("workspace.list", {}, signal)
      .then(readWorkspaceList)
      .catch(() => {
        cache.delete(invoke);
        return { items: [] };
      });
    byInvoke.set(invoke, pending);
  }
  return pending;
}

function useWorkspaceList(context: UiComponentContext, enabled: boolean): WsListData {
  const [result, setResult] = useState<WsListData & { operations: UiComponentContext["operations"] }>();
  const hasOp = enabled && context.operations.some((op) => op.name === "workspace.list");
  useEffect(() => {
    if (!hasOp) return;
    let active = true;
    void fetchWorkspaceList(context).then((data) => {
      if (active) setResult({ operations: context.operations, ...data });
    });
    return () => {
      active = false;
    };
  }, [hasOp, context]);
  return hasOp && result?.operations === context.operations ? result : { items: [] };
}

function buildOptions(
  allLabel: string,
  spaces: readonly string[],
  wsList: WsListData,
  canManage: boolean,
): UiChoiceMenuOption[] {
  const others = canManage ? wsList.items.filter((ws) => ws.id !== wsList.activeId) : [];
  return [
    { value: "", label: allLabel },
    ...spaces.map((space) => ({ value: space, label: space })),
    ...others.map((ws) => ({ value: `${WS_PREFIX}${ws.id}`, label: ws.name })),
    ...(canManage ? [{ value: MANAGE_WORKSPACES_VALUE, label: t("manage-workspaces") }] : []),
  ];
}

function onSpaceChange(context: UiComponentContext, next: string, select: (value: string) => void): void {
  if (next === MANAGE_WORKSPACES_VALUE) {
    if (typeof location !== "undefined") location.hash = "#settings?section=space";
    return;
  }
  if (next.startsWith(WS_PREFIX)) {
    void context
      .invoke("workspace.open", { workspaceId: next.slice(WS_PREFIX.length) }, context.signal)
      .then(() => {
        context.reload?.();
      })
      .catch(() => undefined);
    return;
  }
  select(next);
}

function useSelectedSpace(spaces: readonly string[], raw: UiSpaceSwitcherProps) {
  const controlled = raw.value !== undefined;
  const initial = strProp(raw, "selected", "");
  const [internal, setInternal] = useState(() => (spaces.includes(initial) ? initial : ""));
  const selected = controlled ? (spaces.includes(raw.value ?? "") ? (raw.value ?? "") : "") : internal;

  useEffect(() => {
    if (!controlled && internal && !spaces.includes(internal)) setInternal("");
  }, [controlled, internal, spaces]);

  const select = (next: string) => {
    if (!controlled) setInternal(next);
    raw.onChange?.(next);
  };
  return { selected, select };
}

export default function SpaceSwitcherComponent({
  context,
  props,
}: UiReactComponentProps<UiSpaceSwitcherProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSpaceSwitcherProps;
  const spaces = resolveSpaces(context, raw);
  const workspaceName = useWorkspaceName(context);
  const canManage = !Array.isArray(raw.spaces) && context.operations.some((op) => op.name === "workspace.open");
  const wsList = useWorkspaceList(context, canManage);
  const labelText = strProp(raw, "label", t("space"));
  const allLabel = workspaceName ?? strProp(raw, "allLabel", t("all-spaces"));
  const { selected, select } = useSelectedSpace(spaces, raw);
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const options = buildOptions(allLabel, spaces, wsList, canManage);

  return (
    <div
      className="ui-space-switcher shell-product flex min-w-0 w-full max-w-full items-center sm:w-fit has-[button:focus-visible]:ring-2 has-[button:focus-visible]:ring-ink has-[button:focus-visible]:ring-offset-2 has-[button:focus-visible]:ring-offset-chrome"
      data-selected-space={selected}
    >
      <span className="shell-product-status ml-2 shrink-0" data-status="ready" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <ChoiceMenu
          label={labelText}
          value={selected}
          options={options}
          className="w-full max-w-full min-w-0 !h-[28px] !border-0 !bg-transparent !rounded-l-none !rounded-r-[7px] px-1.5 gap-1 !font-semibold shadow-none focus-visible:!ring-0 focus-visible:!ring-offset-0 hover:!bg-[var(--surface-hover)] sm:px-2 sm:gap-2"
          testId={`space-switcher-${context.instanceId}`}
          onChange={(next) => {
            onSpaceChange(context, next, select);
          }}
        />
      </div>
    </div>
  );
}
