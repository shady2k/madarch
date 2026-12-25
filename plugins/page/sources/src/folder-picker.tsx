import { useEffect, useState, type ReactElement } from "react";
import {
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiSkeletonProps,
} from "@madarch/contract-ui";
import { readOperationErrorCode } from "@madarch/contract-operations";
import { t } from "./messages.ts";

const listFolders = "connections.folders";

interface FolderEntry {
  readonly name: string;
  readonly path: string;
}

interface FolderListing {
  readonly path: string | null;
  readonly parent: string | null;
  readonly items: readonly FolderEntry[];
}

type ListingProps = {
  readonly context: UiComponentContext;
  readonly listing: FolderListing;
  readonly busy: boolean;
  readonly onPath: (path: string | undefined) => void;
  readonly onSelect: (path: string) => void;
};

type ItemsProps = {
  readonly context: UiComponentContext;
  readonly items: readonly FolderEntry[];
  readonly busy: boolean;
  readonly onPath: (path: string) => void;
};

type BodyProps = {
  readonly context: UiComponentContext;
  readonly listing: FolderListing | undefined;
  readonly error: string | undefined;
  readonly busy: boolean;
  readonly onPath: (path: string | undefined) => void;
  readonly onSelect: (path: string) => void;
};

type PickerProps = {
  readonly context: UiComponentContext;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSelect: (path: string) => void;
  readonly disabled?: boolean;
};

type FolderEntryRaw = {
  readonly name?: unknown;
  readonly path?: unknown;
};

type FolderListingRaw = {
  readonly path?: unknown;
  readonly parent?: unknown;
  readonly items?: unknown;
};

function parseEntry(raw: unknown): FolderEntry | undefined {
  const row = record(raw) as FolderEntryRaw | undefined;
  const name = typeof row?.name === "string" ? row.name : "";
  const path = typeof row?.path === "string" ? row.path : "";
  return name && path ? { name, path } : undefined;
}

function parseListing(raw: unknown): FolderListing {
  const row = record(raw) as FolderListingRaw | undefined;
  return {
    path: typeof row?.path === "string" ? row.path : null,
    parent: typeof row?.parent === "string" ? row.parent : null,
    items: Array.isArray(row?.items) ? row.items.flatMap((item) => parseEntry(item) ?? []) : [],
  };
}

function useFolderListing(context: UiComponentContext, open: boolean, path: string | undefined) {
  const [listing, setListing] = useState<FolderListing>();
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
    void context.invoke(listFolders, path === undefined ? {} : { path }, signal).then(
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

function FolderNav({ context, listing, busy, onPath, onSelect }: ListingProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const current = listing.path;
  const parent = listing.parent;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="min-w-0 break-all text-small font-medium text-ink" data-testid="source-folder-current">
        {current ?? t("folders-root")}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {parent ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            data-testid="source-folder-up"
            onClick={() => {
              onPath(parent);
            }}
          >
            {t("folders-up")}
          </Button>
        ) : null}
        {current ? (
          <Button
            type="button"
            disabled={busy}
            data-testid="source-folder-select"
            onClick={() => {
              onSelect(current);
            }}
          >
            {t("folders-select")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function FolderItems({ context, items, busy, onPath }: ItemsProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  if (!items.length) return <p className="m-0 text-small text-muted">{t("folders-empty")}</p>;
  return (
    <ul className="m-0 grid list-none gap-1 p-0">
      {items.map((item) => (
        <li key={item.path}>
          <Button
            type="button"
            variant="ghost"
            className="w-full justify-start text-left"
            disabled={busy}
            data-testid="source-folder-item"
            onClick={() => {
              onPath(item.path);
            }}
          >
            {item.name}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function FolderListing({ context, listing, busy, onPath, onSelect }: ListingProps): ReactElement {
  return (
    <>
      <FolderNav {...{ context, listing, busy, onPath, onSelect }} />
      <FolderItems {...{ context, items: listing.items, busy, onPath }} />
    </>
  );
}

function PickerFooter({ context, onClose }: { readonly context: UiComponentContext; readonly onClose: () => void }) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex justify-end">
      <Button type="button" variant="outline" onClick={onClose}>
        {t("cancel")}
      </Button>
    </div>
  );
}

function FolderBody({ context, listing, error, busy, onPath, onSelect }: BodyProps): ReactElement | null {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Skeleton = context.component<UiSkeletonProps>("ui.skeleton");
  if (error) return <Alert variant="problem">{error}</Alert>;
  if (busy && !listing) return <Skeleton label={t("folders-loading")} />;
  if (!listing) return null;
  return <FolderListing {...{ context, listing, busy, onPath, onSelect }} />;
}

export function ServerFolderPicker({ context, open, onOpenChange, onSelect, disabled }: PickerProps): ReactElement {
  const Dialog = context.component("ui.dialog");
  const Button = context.component<UiButtonProps>("ui.button");
  const [path, setPath] = useState<string>();
  const { listing, error, busy } = useFolderListing(context, open, path);
  useEffect(() => {
    if (!open) setPath(undefined);
  }, [open]);
  const trigger = (
    <Button
      type="button"
      variant="outline"
      {...(disabled ? { disabled: true } : {})}
      data-testid="source-folder-picker-trigger"
    >
      {t("choose-folder")}
    </Button>
  );
  return (
    <Dialog
      title={t("folders-title")}
      closeLabel={t("close")}
      trigger={trigger}
      open={open}
      onOpenChange={onOpenChange}
    >
      <div className="grid gap-3" data-testid="source-folder-picker">
        <FolderBody {...{ context, listing, error, busy, onPath: setPath, onSelect }} />
        <PickerFooter
          context={context}
          onClose={() => {
            onOpenChange(false);
          }}
        />
      </div>
    </Dialog>
  );
}
