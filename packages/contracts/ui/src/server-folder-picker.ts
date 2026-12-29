import { record } from "./helpers.ts";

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
