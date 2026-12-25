import { createElement, type ReactElement } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiViewDescriptionProps,
  type UiViewOptionsProps,
  type ViewDensity,
  type ViewDisplayMode,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const modeItems = (): readonly { readonly id: ViewDisplayMode; readonly label: string }[] => [
  { id: "table", label: t("mode-table") },
  { id: "board", label: t("mode-board") },
  { id: "tree", label: t("mode-tree") },
];

const densityItems = (): readonly { readonly id: ViewDensity; readonly label: string }[] => [
  { id: "normal", label: t("density-normal") },
  { id: "compact", label: t("density-compact") },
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
  const ViewDescription = raw.description ? context.component<UiViewDescriptionProps>("ui.view-description") : null;
  return createElement(
    "div",
    { className: "ui-view-options flex flex-col gap-3", "data-testid": "view-options" },
    raw.description && ViewDescription ? <ViewDescription {...raw.description} /> : null,
    <OptionGroup
      context={context}
      label={t("display")}
      prefix="view-mode"
      current={raw.display}
      items={modeItems()}
      onChange={raw.onDisplayChange}
    />,
    <OptionGroup
      context={context}
      label={t("density")}
      prefix="view-density"
      current={raw.density}
      items={densityItems()}
      onChange={raw.onDensityChange}
    />,
  );
}
