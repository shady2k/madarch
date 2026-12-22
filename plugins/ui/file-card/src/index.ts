import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const fileCardUi: UiToken = { name: "ui.file-card", version: "1.0.0" };
export function createFileCard() {
  return uiPlugin(fileCardUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.file-card",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
