import { readOperationErrorCode } from "@madarch/contract-operations";
import { record } from "./helpers.ts";
import type { UiComponentContext } from "./runtime.ts";

export const LIST_SERVER_FOLDERS = "connections.folders";

export interface UiServerFolderPickerItem {
  readonly name: string;
  readonly path: string;
  readonly git?: boolean;
}

export interface UiServerFolderPickerListing {
  readonly path: string | null;
  readonly parent: string | null;
  readonly roots?: readonly string[];
  readonly items: readonly UiServerFolderPickerItem[];
}

export interface UiServerFolderPickerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPath: (path: string | undefined) => void;
  readonly onSelect: (path: string) => void;
  readonly listing?: UiServerFolderPickerListing;
  readonly error?: string;
  readonly busy?: boolean;
  readonly disabled?: boolean;
}

export interface ServerFolderPickerState {
  readonly path: string | undefined;
  readonly listing: UiServerFolderPickerListing | undefined;
  readonly error: string | undefined;
  readonly busy: boolean;
}

export interface ServerFolderPickerController {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => ServerFolderPickerState;
  readonly setOpen: (open: boolean) => void;
  readonly setPath: (path: string | undefined) => void;
  readonly dispose: () => void;
}

type FolderValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly FolderValue[]
  | { readonly [key: string]: FolderValue };

type FolderEntryRaw = {
  readonly name?: FolderValue;
  readonly path?: FolderValue;
  readonly git?: FolderValue;
};

type FolderListingRaw = {
  readonly path?: FolderValue;
  readonly parent?: FolderValue;
  readonly roots?: FolderValue;
  readonly items?: FolderValue;
};

const EMPTY_STATE: ServerFolderPickerState = {
  path: undefined,
  listing: undefined,
  error: undefined,
  busy: false,
};

function optionalString(value: FolderValue): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function parseEntry(raw: FolderValue): UiServerFolderPickerItem | undefined {
  const row = record(raw) as FolderEntryRaw | undefined;
  if (!row) return undefined;
  const name = optionalString(row.name);
  const path = optionalString(row.path);
  if (!name || !path) return undefined;
  return row.git === true ? { name, path, git: true } : { name, path };
}

function parseRoots(raw: FolderValue): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((root): root is string => typeof root === "string");
}

function parseItems(raw: FolderValue): UiServerFolderPickerItem[] {
  if (!Array.isArray(raw)) return [];
  return (raw as readonly FolderValue[]).flatMap((item) => parseEntry(item) ?? []);
}

export function parseServerFolderListing(raw: unknown): UiServerFolderPickerListing {
  const row = record(raw) as FolderListingRaw | undefined;
  const roots = parseRoots(row?.roots);
  return {
    path: optionalString(row?.path) ?? null,
    parent: optionalString(row?.parent) ?? null,
    ...(roots ? { roots } : {}),
    items: parseItems(row?.items),
  };
}

interface PickerOptions {
  readonly context: Pick<UiComponentContext, "invoke" | "signal">;
  readonly formatError: (code: string | undefined) => string;
}

class FolderPickerStore implements ServerFolderPickerController {
  private state: ServerFolderPickerState = EMPTY_STATE;
  private open = false;
  private controller: AbortController | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: PickerOptions) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): ServerFolderPickerState => this.state;

  readonly setOpen = (nextOpen: boolean): void => {
    if (nextOpen === this.open) return;
    this.open = nextOpen;
    if (!nextOpen) {
      this.abort();
      this.emit(EMPTY_STATE);
      return;
    }
    this.load(undefined);
  };

  readonly setPath = (nextPath: string | undefined): void => {
    if (!this.open) return;
    this.load(nextPath);
  };

  readonly dispose = (): void => {
    this.open = false;
    this.abort();
  };

  private emit(next: ServerFolderPickerState): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  private abort(): void {
    this.controller?.abort();
    this.controller = undefined;
  }

  private finish(request: AbortController, signal: AbortSignal, next: ServerFolderPickerState): void {
    if (signal.aborted || this.controller !== request) return;
    this.controller = undefined;
    this.emit(next);
  }

  private load(nextPath: string | undefined): void {
    this.abort();
    const request = new AbortController();
    this.controller = request;
    const signal = AbortSignal.any([this.options.context.signal, request.signal]);
    // Preserve the last loaded listing while navigating so errors or slow requests do not blank the dialog.
    this.emit({ path: nextPath, listing: this.state.listing, error: undefined, busy: true });
    const input = nextPath === undefined ? {} : { path: nextPath };
    void this.options.context.invoke(LIST_SERVER_FOLDERS, input, signal).then(
      (result) => {
        this.finish(request, signal, {
          path: nextPath,
          listing: parseServerFolderListing(result),
          error: undefined,
          busy: false,
        });
      },
      (failure: unknown) => {
        this.finish(request, signal, {
          path: nextPath,
          listing: this.state.listing,
          error: this.options.formatError(readOperationErrorCode(failure)),
          busy: false,
        });
      },
    );
  }
}

export function createServerFolderPickerController(options: PickerOptions): ServerFolderPickerController {
  return new FolderPickerStore(options);
}
