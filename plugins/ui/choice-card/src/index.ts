import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const choiceCardUi: UiToken = { name: "ui.choice-card", version: "1.0.0" };

export function createChoiceCard() {
  return uiPlugin(choiceCardUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.choice-card",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
