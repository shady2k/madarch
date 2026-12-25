import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const componentInspectorUi: UiToken = { name: "ui.component-inspector", version: "1.0.0" };
export function createComponentInspector() {
  return uiPlugin(componentInspectorUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.component-inspector",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
