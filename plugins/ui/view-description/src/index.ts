import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const viewDescriptionUi: UiToken = { name: "ui.view-description", version: "1.0.0" };

export function createViewDescription() {
  return uiPlugin(viewDescriptionUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.view-description",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
