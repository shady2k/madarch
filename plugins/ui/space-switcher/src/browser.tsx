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

export default function SpaceSwitcherComponent({
  context,
  props,
}: UiReactComponentProps<UiSpaceSwitcherProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSpaceSwitcherProps;
  const spaces = resolveSpaces(context, raw);
  const labelText = strProp(raw, "label", t("space"));
  const controlled = raw.value !== undefined;
  const initial = strProp(raw, "selected", "");
  const [internal, setInternal] = useState(() => (spaces.includes(initial) ? initial : ""));
  const selected = controlled ? (spaces.includes(raw.value ?? "") ? (raw.value ?? "") : "") : internal;

  useEffect(() => {
    if (!controlled && internal && !spaces.includes(internal)) setInternal("");
  }, [controlled, internal, spaces]);

  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const options: UiChoiceMenuOption[] = [
    { value: "", label: strProp(raw, "allLabel", "All spaces") },
    ...spaces.map((space) => ({ value: space, label: space })),
  ];

  return (
    <div className="ui-space-switcher min-w-0 w-full max-w-full" data-selected-space={selected}>
      <ChoiceMenu
        label={labelText}
        value={selected}
        options={options}
        className="w-full max-w-full min-w-0 px-2 gap-1 sm:px-3 sm:gap-2"
        testId={`space-switcher-${context.instanceId}`}
        onChange={(next) => {
          if (!controlled) setInternal(next);
          raw.onChange?.(next);
        }}
      />
    </div>
  );
}
