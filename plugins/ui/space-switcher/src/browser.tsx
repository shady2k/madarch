import {
  workspaceCurrentOperation,
  workspaceListOperation,
  workspaceOpenOperation,
} from "@madarch/contract-workspace-state";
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

function fromItems(items: object): string[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    const raw = typeof item === "string" ? item : record(item)?.space;
    return typeof raw === "string" && raw.trim() ? [raw.trim()] : [];
  });
}

function spacesFromData(ctx: UiComponentContext): string[] {
  const items = record(ctx.data)?.items ?? ctx.data;
  return Array.isArray(items) ? fromItems(items) : [];
}

function resolveSpaces(ctx: UiComponentContext, raw: UiSpaceSwitcherProps): string[] {
  const list = Array.isArray(raw.spaces)
    ? fromItems(raw.spaces)
    : ctx.data !== undefined
      ? spacesFromData(ctx)
      : ctx.operations.flatMap((op) => (op.collection?.space ? [op.collection.space] : []));
  return [...new Set(list)];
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
    pending = workspaceCurrentOperation
      .call({ invoke: (name, input) => invoke(name, input, signal) }, {})
      .then(({ name }) => name?.trim() || undefined)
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
  const hasOp = operations.some((op) => op.name === workspaceCurrentOperation.name);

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

function readWorkspaceList({
  workspaces,
  activeWorkspaceId,
}: Awaited<ReturnType<typeof workspaceListOperation.call>>): WsListData {
  const items = workspaces.flatMap(({ id, name }) => {
    const key = id.trim();
    return key ? [{ id: key, name: name.trim() || key }] : [];
  });
  const activeId = activeWorkspaceId?.trim();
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
    pending = workspaceListOperation
      .call({ invoke: (name, input) => invoke(name, input, signal) }, {})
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
  const hasOp = enabled && context.operations.some((op) => op.name === workspaceListOperation.name);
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
    void workspaceOpenOperation
      .call(
        { invoke: (name, input) => context.invoke(name, input, context.signal) },
        { workspaceId: next.slice(WS_PREFIX.length) },
      )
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
  const canManage = context.operations.some((op) => op.name === workspaceOpenOperation.name);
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
