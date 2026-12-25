import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const serverFolderPickerUi: UiToken = { name: "ui.server-folder-picker", version: "1.0.0" };

export function createServerFolderPicker() {
  return uiPlugin(serverFolderPickerUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.server-folder-picker",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
