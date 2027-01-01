import { createElement, type ReactNode, type ReactElement } from "react";
import {
  type UiBadgeProps,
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
      className="whitespace-nowrap max-sm:px-2"
      disabled={raw.busy === true}
      data-testid="view-save-as"
      onClick={raw.onSaveAs}
    >
      <Icon name="save" size={14} className="shrink-0" />
      <span className="max-sm:sr-only">{t("save-as")}</span>
    </Button>
  );
}

function SelectorActions({
  context,
  raw,
  hasTabs,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiViewSelectorProps;
  readonly hasTabs: boolean;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const className = hasTabs
    ? "flex w-full min-w-0 flex-wrap items-center justify-between gap-1 sm:ml-auto sm:w-auto sm:flex-nowrap sm:justify-end sm:gap-1.5"
    : "flex min-w-0 flex-wrap items-center justify-start gap-1 sm:ml-auto sm:w-auto sm:flex-nowrap sm:gap-1.5";
  return (
    <div className={className} data-testid="view-selector-actions">
      <SaveAsButton context={context} raw={raw} />
      {raw.canAbout ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="whitespace-nowrap max-sm:px-2"
          data-testid="view-about"
          onClick={raw.onAbout}
        >
          <Icon name="info" size={14} className="shrink-0" />
          <span className="max-sm:sr-only">{t("about-view")}</span>
        </Button>
      ) : null}
      <div className="flex shrink-0 items-center gap-1 sm:gap-1.5 [&_button]:whitespace-nowrap max-sm:[&_button]:px-2">
        {raw.actions as ReactNode}
      </div>
    </div>
  );
}

function DefaultViewBadge({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiViewSelectorProps;
}): ReactElement | null {
  if (raw.description || raw.hideDefaultBadge) return null;
  const activeId = raw.active?.id;
  const activeView = activeId ? raw.views.find((view) => view.ref.id === activeId) : undefined;
  if (activeView?.isDefault !== true) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <Badge variant="neutral" className="shrink-0 whitespace-nowrap" data-testid="view-description-default">
      {t("default")}
    </Badge>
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
  const hasTabs = raw.views.length > 1 || (raw.showSingleView === true && raw.views.length === 1);
  return createElement(
    "div",
    {
      className: "ui-view-selector flex min-w-0 flex-col gap-1.5",
      "data-testid": "view-selector",
    },
    createElement(
      "div",
      { className: "flex min-w-0 flex-wrap items-center justify-between gap-1.5 sm:gap-2" },
      hasTabs ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
          <Tabs
            className="max-sm:flex-wrap"
            items={raw.views.map((view) => ({ id: view.ref.id, label: view.title, active: activeId === view.ref.id }))}
            {...(activeId ? { activeId } : {})}
            label={t("views")}
            onSelect={(id) => {
              const found = raw.views.find((v) => v.ref.id === id);
              if (found) raw.onSelect(found.ref);
            }}
          />
          <DefaultViewBadge context={context} raw={raw} />
        </div>
      ) : (
        <DefaultViewBadge context={context} raw={raw} />
      ),
      <SelectorActions context={context} raw={raw} hasTabs={hasTabs} />,
    ),
    raw.description ? <ViewDescriptionLine context={context} raw={raw.description} /> : null,
  );
}
