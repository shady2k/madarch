import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const collectionMessageUi: UiToken = { name: "ui.collection-message", version: "1.0.0" };

export function createCollectionMessage() {
  return uiPlugin(collectionMessageUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.collection-message",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
