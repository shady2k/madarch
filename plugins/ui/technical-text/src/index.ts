import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const technicalTextUi: UiToken = { name: "ui.technical-text", version: "1.0.0" };

export function createTechnicalText() {
  return uiPlugin(technicalTextUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.technical-text",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
