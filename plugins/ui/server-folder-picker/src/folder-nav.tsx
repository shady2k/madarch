import type { ReactElement } from "react";
import type {
  UiBreadcrumbProps,
  UiButtonProps,
  UiComponentContext,
  UiServerFolderPickerProps,
} from "@madarch/contract-ui";
import { folderCrumbs } from "./crumbs.ts";
import type { PickerState } from "./state.ts";
import { t } from "./messages.ts";

type NavProps = {
  readonly context: UiComponentContext;
  readonly props: UiServerFolderPickerProps;
  readonly state: PickerState;
};

function HiddenToggle({
  context,
  state,
  disabled,
}: {
  readonly context: UiComponentContext;
  readonly state: PickerState;
  readonly disabled: boolean;
}): ReactElement | null {
  if (state.hiddenCount <= 0) return null;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-pressed={state.showHidden}
      disabled={disabled}
      data-testid="source-folder-hidden-toggle"
      onClick={state.onToggleHidden}
    >
      {state.showHidden ? t("hide-hidden") : t("show-hidden")}
    </Button>
  );
}

function NavActions({
  context,
  props,
  state,
  parent,
}: {
  readonly context: UiComponentContext;
  readonly props: UiServerFolderPickerProps;
  readonly state: PickerState;
  readonly parent: string;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const disabled = Boolean(props.disabled);
  return (
    <div className="sf-nav-actions">
      <HiddenToggle context={context} state={state} disabled={disabled} />
      <Button
        type="button"
        variant="outline"
        disabled={Boolean(props.busy) || disabled}
        data-testid="source-folder-up"
        onClick={() => {
          props.onPath(parent);
        }}
      >
        {t("up")}
      </Button>
    </div>
  );
}

export function FolderNav({ context, props, state }: NavProps): ReactElement | null {
  const listing = props.listing;
  if (!listing) return null;
  const Breadcrumb = context.component<UiBreadcrumbProps>("ui.breadcrumb");
  const items = folderCrumbs(listing, t("roots"), props.onPath);
  return (
    <div className="sf-nav" data-testid="source-folder-nav">
      <Breadcrumb items={items} />
      {listing.parent ? <NavActions context={context} props={props} state={state} parent={listing.parent} /> : null}
    </div>
  );
}
