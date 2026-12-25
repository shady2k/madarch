import { useEffect, useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiDialogProps,
  UiReactComponentProps,
  UiServerFolderPickerItem,
  UiServerFolderPickerProps,
} from "@madarch/contract-ui";
import { folderEntries } from "./entries.ts";
import { FolderNav } from "./folder-nav.tsx";
import { FolderBody } from "./folder-rows.tsx";
import { PickerFooter } from "./picker-footer.tsx";
import type { PickerState } from "./state.ts";
import { t } from "./messages.ts";

function usePickerState(open: boolean, items: readonly UiServerFolderPickerItem[]): PickerState {
  const [showHidden, setShowHidden] = useState(false);
  useEffect(() => {
    if (!open) setShowHidden(false);
  }, [open]);
  const { visible, hiddenCount } = folderEntries(items, showHidden);
  return {
    showHidden,
    hiddenCount,
    visible,
    onToggleHidden: () => {
      setShowHidden((value) => !value);
    },
  };
}

function pickerTrigger(context: UiComponentContext, disabled: boolean): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button type="button" variant="outline" disabled={disabled} data-testid="source-folder-picker-trigger">
      {t("trigger")}
    </Button>
  );
}

function PickerBody({
  context,
  props,
  state,
}: {
  readonly context: UiComponentContext;
  readonly props: UiServerFolderPickerProps;
  readonly state: PickerState;
}): ReactElement {
  const listing = props.listing;
  return (
    <div className="sf-dialog-body" data-testid="source-folder-picker">
      {listing ? <FolderNav context={context} props={props} state={state} /> : null}
      <div className="sf-rows">
        <FolderBody context={context} props={props} state={state} />
      </div>
      <PickerFooter context={context} props={props} current={listing?.path ?? null} />
    </div>
  );
}

function PickerDialog({
  context,
  props,
}: {
  readonly context: UiComponentContext;
  readonly props: UiServerFolderPickerProps;
}): ReactElement {
  const Dialog = context.component<UiDialogProps>("ui.dialog");
  const state = usePickerState(props.open, props.listing?.items ?? []);
  return (
    <Dialog
      title={t("title")}
      subtitle={t("subtitle")}
      closeLabel={t("close")}
      trigger={pickerTrigger(context, Boolean(props.disabled))}
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="picker"
    >
      <PickerBody context={context} props={props} state={state} />
    </Dialog>
  );
}

export default function ServerFolderPicker({
  context,
  props,
}: UiReactComponentProps<UiServerFolderPickerProps>): ReactElement | null {
  if (!props) return null;
  return <PickerDialog context={context} props={props} />;
}
