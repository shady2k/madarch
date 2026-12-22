import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const choiceMenuUi: UiToken = { name: "ui.choice-menu", version: "1.0.0" };

export function createChoiceMenu() {
  return uiPlugin(choiceMenuUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.choice-menu",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
