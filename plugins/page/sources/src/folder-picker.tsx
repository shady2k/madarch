import { useEffect, useMemo, useSyncExternalStore, type ReactElement } from "react";
import {
  createServerFolderPickerController,
  type UiComponentContext,
  type UiServerFolderPickerProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

type ListingProps = {
  readonly context: UiComponentContext;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelect: (path: string) => void;
  readonly disabled?: boolean;
};

export function ServerFolderPicker({
  context,
  open,
  onOpenChange,
  onSelect,
  disabled,
}: ListingProps): ReactElement | null {
  const Picker = context.component<UiServerFolderPickerProps>("ui.server-folder-picker");
  const controller = useMemo(
    () =>
      createServerFolderPickerController({
        context,
        formatError: (code) => t(code ?? "folders-error"),
      }),
    [context],
  );
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => {
    controller.setOpen(open);
  }, [controller, open]);
  useEffect(
    () => () => {
      controller.dispose();
    },
    [controller],
  );
  return (
    <Picker
      open={open}
      onOpenChange={onOpenChange}
      onPath={controller.setPath}
      onSelect={onSelect}
      {...(state.listing !== undefined ? { listing: state.listing } : {})}
      {...(state.error !== undefined ? { error: state.error } : {})}
      busy={state.busy}
      {...(disabled ? { disabled: true } : {})}
    />
  );
}
