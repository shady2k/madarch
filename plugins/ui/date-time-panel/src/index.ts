import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const dateTimePanelUi: UiToken = { name: "ui.date-time-panel", version: "1.0.0" };

export function createDateTimePanel() {
  return uiPlugin(dateTimePanelUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.date-time-panel",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
