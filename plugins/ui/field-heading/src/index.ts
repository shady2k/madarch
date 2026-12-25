import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const fieldHeadingUi: UiToken = { name: "ui.field-heading", version: "1.0.0" };

export function createFieldHeading() {
  return uiPlugin(fieldHeadingUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.field-heading",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
