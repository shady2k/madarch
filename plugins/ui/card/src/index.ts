import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const cardUi: UiToken = { name: "ui.card", version: "1.0.0" };
export function createCard() {
  return uiPlugin(cardUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.card",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
