import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const offlineActionUi: UiToken = { name: "ui.offline-action", version: "1.0.0" };

export function createOfflineAction() {
  return uiPlugin(offlineActionUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.offline-action",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
