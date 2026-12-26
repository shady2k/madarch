import { createElement, type ReactNode, type ReactElement } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiReactComponentProps,
  type UiTabsProps,
  type UiViewDescriptionProps,
  type UiViewSelectorProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function SaveAsButton({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiViewSelectorProps;
}): ReactElement | null {
  if (!raw.canSave) return null;
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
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
  );
}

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
    <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-1.5 sm:ml-auto sm:w-auto sm:justify-end">
      <SaveAsButton context={context} raw={raw} />
      {raw.canAbout ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="order-2 sm:order-none"
          data-testid="view-about"
          onClick={raw.onAbout}
        >
          <Icon name="info" size={14} className="shrink-0" />
          <span>{t("about-view")}</span>
        </Button>
      ) : null}
      <div className="order-1 flex items-center gap-1.5 sm:order-none">{raw.actions as ReactNode}</div>
    </div>
  );
}

function ViewDescriptionLine({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiViewDescriptionProps;
}): ReactElement {
  const ViewDescription = context.component<UiViewDescriptionProps>("ui.view-description");
  return <ViewDescription {...raw} />;
}

export default function ViewSelectorComponent({
  context,
  props,
}: UiReactComponentProps<UiViewSelectorProps>): ReactElement {
  const raw = (props ?? context.props) as UiViewSelectorProps;
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const activeId = raw.active?.id;
  return createElement(
    "div",
    {
      className: "ui-view-selector flex min-w-0 flex-col gap-2 border-b border-line pb-2",
      "data-testid": "view-selector",
    },
    createElement(
      "div",
      { className: "flex min-w-0 flex-wrap items-center justify-between gap-2" },
      raw.views.length > 1 || (raw.showSingleView && raw.views.length === 1) ? (
        <Tabs
          items={raw.views.map((view) => ({ id: view.ref.id, label: view.title, active: activeId === view.ref.id }))}
          {...(activeId ? { activeId } : {})}
          label={t("views")}
          onSelect={(id) => {
            const found = raw.views.find((v) => v.ref.id === id);
            if (found) raw.onSelect(found.ref);
          }}
        />
      ) : null,
      <SelectorActions context={context} raw={raw} />,
    ),
    raw.description ? <ViewDescriptionLine context={context} raw={raw.description} /> : null,
  );
}
