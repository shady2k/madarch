import { useEffect, useState, type ReactElement } from "react";
import {
  record,
  type UiComponentContext,
  type UiServerFolderPickerItem,
  type UiServerFolderPickerListing,
  type UiServerFolderPickerProps,
} from "@madarch/contract-ui";
import { readOperationErrorCode } from "@madarch/contract-operations";
import { t } from "./messages.ts";

export const LIST_FOLDERS = "connections.folders";

type ListingProps = {
  readonly context: UiComponentContext;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelect: (path: string) => void;
  readonly disabled?: boolean;
};

type FolderEntryRaw = {
  readonly name?: unknown;
  readonly path?: unknown;
  readonly git?: unknown;
};

type FolderListingRaw = {
  readonly path?: unknown;
  readonly parent?: unknown;
  readonly roots?: unknown;
  readonly items?: unknown;
};

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseEntry(raw: unknown): UiServerFolderPickerItem | undefined {
  const row = record(raw) as FolderEntryRaw | undefined;
  if (!row) return undefined;
  const name = optionalString(row.name);
  const path = optionalString(row.path);
  if (!name || !path) return undefined;
  return row.git === true ? { name, path, git: true } : { name, path };
}

function parseRoots(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((root): root is string => typeof root === "string");
}

function parseItems(raw: unknown): UiServerFolderPickerItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => parseEntry(item) ?? []);
}

function parseListing(raw: unknown): UiServerFolderPickerListing {
  const row = record(raw) as FolderListingRaw | undefined;
  const roots = parseRoots(row?.roots);
  return {
    path: optionalString(row?.path) ?? null,
    parent: optionalString(row?.parent) ?? null,
    ...(roots ? { roots } : {}),
    items: parseItems(row?.items),
  };
}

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
    void context.invoke(LIST_FOLDERS, path === undefined ? {} : { path }, signal).then(
      (result) => {
        if (signal.aborted) return;
        setListing(parseListing(result));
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
