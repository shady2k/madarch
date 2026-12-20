import { useEffect, useRef, useState, type ReactElement } from "react";
import { record, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { ChoiceMenu, FieldLabel, InlineGroup, type ChoiceMenuOption } from "@madarch/ui-primitives";

function strProp(props: UiComponentContext["props"], key: string, fallback: string): string {
  const value = props?.[key];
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

function resolveSpaces(ctx: UiComponentContext): string[] {
  const raw = Array.isArray(ctx.props?.spaces)
    ? fromItems(ctx.props.spaces)
    : ctx.data !== undefined
      ? fromItems(ctx.data)
      : ctx.operations.flatMap((op) => (op.collection?.space ? [op.collection.space] : []));
  return [...new Set(raw)];
}

function applyFilter(selector: string, space: string): void {
  if (!selector) return;
  for (const node of document.querySelectorAll<HTMLElement>(selector)) {
    const itemSpaceName = node.dataset.space;
    if (itemSpaceName) node.hidden = Boolean(space) && itemSpaceName !== space;
  }
}

function emitSpace(el: HTMLDivElement | null, instanceId: string, space: string): void {
  el?.dispatchEvent(new CustomEvent("madarch:space-change", { detail: { instanceId, space }, bubbles: true }));
}

export default function SpaceSwitcherComponent({ context }: UiReactComponentProps): ReactElement {
  const spaces = resolveSpaces(context);
  const labelText = strProp(context.props, "label", "Space");
  const selector = strProp(context.props, "targetSelector", "");
  const initial = strProp(context.props, "selected", "");
  const [selected, setSelected] = useState(() => (spaces.includes(initial) ? initial : ""));
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    applyFilter(selector, selected);
  }, [selector, selected]);

  const options: ChoiceMenuOption[] = [
    { value: "", label: strProp(context.props, "allLabel", "All spaces") },
    ...spaces.map((space) => ({ value: space, label: space })),
  ];

  return (
    <div ref={rootRef} className="ui-space-switcher" data-selected-space={selected}>
      <InlineGroup gap={2} className="items-center">
        <FieldLabel htmlFor={`space-switcher-${context.instanceId}`}>{labelText}</FieldLabel>
        <ChoiceMenu
          label={labelText}
          value={selected}
          options={options}
          testId={`space-switcher-${context.instanceId}`}
          onChange={(next) => {
            setSelected(next);
            applyFilter(selector, next);
            emitSpace(rootRef.current, context.instanceId, next);
          }}
        />
      </InlineGroup>
    </div>
  );
}
