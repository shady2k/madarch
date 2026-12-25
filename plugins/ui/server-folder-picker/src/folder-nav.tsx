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

function UpButton({
  context,
  props,
  parent,
}: {
  readonly context: UiComponentContext;
  readonly props: UiServerFolderPickerProps;
  readonly parent: string;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="outline"
      disabled={Boolean(props.busy) || Boolean(props.disabled)}
      data-testid="source-folder-up"
      onClick={() => {
        props.onPath(parent);
      }}
    >
      {t("up")}
    </Button>
  );
}

export function FolderNav({ context, props, state }: NavProps): ReactElement | null {
  const listing = props.listing;
  if (!listing) return null;
  const Breadcrumb = context.component<UiBreadcrumbProps>("ui.breadcrumb");
  const items = folderCrumbs(listing, t("roots"), props.onPath);
  return (
    <div className="sf-nav" data-testid="source-folder-nav">
      {listing.parent ? <UpButton context={context} props={props} parent={listing.parent} /> : null}
      <Breadcrumb items={items} />
      <HiddenToggle context={context} state={state} disabled={Boolean(props.disabled)} />
    </div>
  );
}
