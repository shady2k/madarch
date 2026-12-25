import type { UiServerFolderPickerItem } from "@madarch/contract-ui";

export interface PickerState {
  readonly showHidden: boolean;
  readonly hiddenCount: number;
  readonly visible: readonly UiServerFolderPickerItem[];
  readonly onToggleHidden: () => void;
}
