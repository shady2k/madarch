import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const fileCardUi: UiToken = { name: "ui.file-card.v1" };
export function createFileCard() {
  return uiPlugin(fileCardUi, {
    slot: "component.v1",
    componentId: "ui.file-card",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
