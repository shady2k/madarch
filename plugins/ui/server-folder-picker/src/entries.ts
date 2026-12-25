import type { UiServerFolderPickerItem } from "@madarch/contract-ui";

export function folderEntries(
  items: readonly UiServerFolderPickerItem[],
  showHidden: boolean,
): { readonly visible: readonly UiServerFolderPickerItem[]; readonly hiddenCount: number } {
  const normal: UiServerFolderPickerItem[] = [];
  const hidden: UiServerFolderPickerItem[] = [];
  for (const item of items) (item.name.startsWith(".") ? hidden : normal).push(item);
  return { visible: showHidden ? [...normal, ...hidden] : normal, hiddenCount: hidden.length };
}
