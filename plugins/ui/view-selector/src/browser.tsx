import type { ReactElement } from "react";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiReactComponentProps,
  type UiViewSelectorProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function SelectorActions({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiViewSelectorProps;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {raw.canSave ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={raw.busy === true}
          data-testid="view-save-as"
          onClick={raw.onSaveAs}
        >
          <Icon name="save" size={14} className="shrink-0" />
          <span>{t("save-as")}</span>
        </Button>
      ) : null}
      {raw.canAbout ? (
        <Button type="button" variant="ghost" size="sm" data-testid="view-about" onClick={raw.onAbout}>
          <Icon name="info" size={14} className="shrink-0" />
          <span>{t("about-view")}</span>
        </Button>
      ) : null}
    </div>
  );
}

export default function ViewSelectorComponent({
  context,
  props,
}: UiReactComponentProps<UiViewSelectorProps>): ReactElement {
  const raw = (props ?? context.props) as UiViewSelectorProps;
  const Button = context.component<UiButtonProps>("ui.button");
  const activeId = raw.active?.id;
  return (
    <div
      className="ui-view-selector flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-line pb-2"
      data-testid="view-selector"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1" role="tablist" aria-label={t("views")}>
        {raw.views.map((view) => {
          const isActive = activeId === view.ref.id;
          return (
            <Button
              key={`${view.ref.entityKind}:${view.ref.id}`}
              type="button"
              variant={isActive ? "default" : "ghost"}
              size="sm"
              role="tab"
              aria-selected={isActive}
              disabled={raw.busy === true}
              className={cn("shrink-0", isActive && "font-medium")}
              data-testid={`view-tab-${view.ref.id}`}
              onClick={() => {
                raw.onSelect(view.ref);
              }}
            >
              {view.title}
            </Button>
          );
        })}
      </div>
      <SelectorActions context={context} raw={raw} />
    </div>
  );
}
