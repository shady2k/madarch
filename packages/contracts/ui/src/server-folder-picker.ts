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
