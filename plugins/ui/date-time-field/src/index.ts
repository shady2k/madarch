import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const dateTimeFieldUi: UiToken = { name: "ui.date-time-field", version: "1.0.0" };

export function createDateTimeField() {
  return uiPlugin(dateTimeFieldUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.date-time-field",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
