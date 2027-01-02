import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const typeAuthoringGuideUi: UiToken = { name: "ui.type-authoring-guide", version: "1.0.0" };

export function createTypeAuthoringGuide() {
  return uiPlugin(typeAuthoringGuideUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.type-authoring-guide",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
