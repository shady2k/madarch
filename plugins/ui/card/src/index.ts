import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const cardUi: UiToken = { name: "ui.card.v1" };
export function createCard() {
  return uiPlugin(cardUi, {
    slot: "component.v1",
    componentId: "ui.card",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
