import { createElement, type ReactElement } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiViewOptionsProps,
  type ViewDensity,
  type ViewDisplayMode,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const MODES: readonly { readonly id: ViewDisplayMode; readonly key: "mode-table" | "mode-board" | "mode-tree" }[] = [
  { id: "table", key: "mode-table" },
  { id: "board", key: "mode-board" },
  { id: "tree", key: "mode-tree" },
];

const DENSITIES: readonly { readonly id: ViewDensity; readonly key: "density-normal" | "density-compact" }[] = [
  { id: "normal", key: "density-normal" },
  { id: "compact", key: "density-compact" },
];

function OptionGroup<T extends string>(p: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly prefix: string;
  readonly current: T;
  readonly items: readonly { readonly id: T; readonly label: string }[];
  readonly onChange: (value: T) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-meta font-medium text-muted">{p.label}</span>
      <div className="flex flex-wrap gap-1">
        {p.items.map((item) => (
          <Button
            key={item.id}
            type="button"
            variant={p.current === item.id ? "default" : "outline"}
            size="sm"
            aria-pressed={p.current === item.id}
            data-testid={`${p.prefix}-${item.id}`}
            onClick={() => {
              p.onChange(item.id);
            }}
          >
            {item.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

export default function ViewOptionsComponent({
  context,
  props,
}: UiReactComponentProps<UiViewOptionsProps>): ReactElement {
  const raw = (props ?? context.props) as UiViewOptionsProps;
  return createElement(
    "div",
    { className: "ui-view-options flex flex-col gap-3", "data-testid": "view-options" },
    <OptionGroup
      context={context}
      label={t("display")}
      prefix="view-mode"
      current={raw.display}
      items={MODES.map((m) => ({ id: m.id, label: t(m.key) }))}
      onChange={raw.onDisplayChange}
    />,
    <OptionGroup
      context={context}
      label={t("density")}
      prefix="view-density"
      current={raw.density}
      items={DENSITIES.map((d) => ({ id: d.id, label: t(d.key) }))}
      onChange={raw.onDensityChange}
    />,
  );
}
