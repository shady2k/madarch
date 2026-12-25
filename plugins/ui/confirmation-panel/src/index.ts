import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const confirmationPanelUi: UiToken = { name: "ui.confirmation-panel", version: "1.0.0" };

export function createConfirmationPanel() {
  return uiPlugin(confirmationPanelUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.confirmation-panel",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
