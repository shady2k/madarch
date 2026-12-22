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
  const labelText = strProp(raw, "label", t("space"));
  const allLabel = workspaceName ?? strProp(raw, "allLabel", t("all-spaces"));
  const { selected, select } = useSelectedSpace(spaces, raw);
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const options: UiChoiceMenuOption[] = [
    { value: "", label: allLabel },
    ...spaces.map((space) => ({ value: space, label: space })),
  ];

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
          onChange={select}
        />
      </div>
    </div>
  );
}
