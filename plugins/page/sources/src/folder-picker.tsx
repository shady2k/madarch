import { useEffect, useState, type ReactElement } from "react";
import {
  LIST_SERVER_FOLDERS,
  parseServerFolderListing,
  type UiComponentContext,
  type UiServerFolderPickerListing,
  type UiServerFolderPickerProps,
} from "@madarch/contract-ui";
import { readOperationErrorCode } from "@madarch/contract-operations";
import { t } from "./messages.ts";

type ListingProps = {
  readonly context: UiComponentContext;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelect: (path: string) => void;
  readonly disabled?: boolean;
};

function useFolderListing(context: UiComponentContext, open: boolean, path: string | undefined) {
  const [listing, setListing] = useState<UiServerFolderPickerListing>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) {
      setListing(undefined);
      setError(undefined);
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    setListing(undefined);
    setError(undefined);
    setBusy(true);
    void context.invoke(LIST_SERVER_FOLDERS, path === undefined ? {} : { path }, signal).then(
      (result) => {
        if (signal.aborted) return;
        setListing(parseServerFolderListing(result));
        setBusy(false);
      },
      (failure: unknown) => {
        if (signal.aborted) return;
        setError(t(readOperationErrorCode(failure) ?? "folders-error"));
        setBusy(false);
      },
    );
    return () => {
      controller.abort();
    };
  }, [context, open, path]);
  return { listing, error, busy };
}

export function ServerFolderPicker({
  context,
  open,
  onOpenChange,
  onSelect,
  disabled,
}: ListingProps): ReactElement | null {
  const Picker = context.component<UiServerFolderPickerProps>("ui.server-folder-picker");
  const [path, setPath] = useState<string>();
  const { listing, error, busy } = useFolderListing(context, open, path);
  useEffect(() => {
    if (!open) setPath(undefined);
  }, [open]);
  return (
    <Picker
      open={open}
      onOpenChange={onOpenChange}
      onPath={setPath}
      onSelect={onSelect}
      {...(listing !== undefined ? { listing } : {})}
      {...(error !== undefined ? { error } : {})}
      busy={busy}
      {...(disabled ? { disabled: true } : {})}
    />
  );
}
