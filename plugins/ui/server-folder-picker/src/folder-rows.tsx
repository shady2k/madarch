import type { ReactElement } from "react";
import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiIconProps,
  UiServerFolderPickerItem,
  UiServerFolderPickerProps,
  UiPageLoadingProps,
} from "@madarch/contract-ui";
import type { PickerState } from "./state.ts";
import { t } from "./messages.ts";

type RowProps = {
  readonly context: UiComponentContext;
  readonly item: UiServerFolderPickerItem;
  readonly blocked: boolean;
  readonly onOpen: (path: string) => void;
};

function FolderRow({ context, item, blocked, onOpen }: RowProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <li>
      <Button
        type="button"
        variant="ghost"
        className="sf-row"
        disabled={blocked}
        data-testid="source-folder-item"
        onClick={() => {
          onOpen(item.path);
        }}
      >
        <Icon name={item.git ? "folder-git-2" : "folder"} size={16} className="sf-row-icon" aria-hidden={true} />
        <span className="sf-row-name">{item.name}</span>
        {item.git ? <span className="sf-row-git">{t("git")}</span> : null}
        <Icon name="chevron-right" size={16} className="sf-row-chevron" aria-hidden={true} />
      </Button>
    </li>
  );
}

type BodyProps = {
  readonly context: UiComponentContext;
  readonly props: UiServerFolderPickerProps;
  readonly state: PickerState;
};

function emptyMessage(state: PickerState): string {
  const hiddenOnly = state.hiddenCount > 0 && !state.showHidden;
  return hiddenOnly ? t("empty-hidden") : t("empty");
}

function rowBlocked(props: UiServerFolderPickerProps): boolean {
  return Boolean(props.busy) || Boolean(props.disabled);
}

export function FolderBody({ context, props, state }: BodyProps): ReactElement | null {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  if (props.error) return <Alert variant="problem">{props.error}</Alert>;
  const listing = props.listing;
  if (Boolean(props.busy) && !listing) return <PageLoading label={t("loading")} variant="strip" />;
  if (!listing) return null;
  if (!state.visible.length) return <p className="sf-empty">{emptyMessage(state)}</p>;
  return (
    <ul className="sf-row-list">
      {state.visible.map((item) => (
        <FolderRow key={item.path} context={context} item={item} blocked={rowBlocked(props)} onOpen={props.onPath} />
      ))}
    </ul>
  );
}
