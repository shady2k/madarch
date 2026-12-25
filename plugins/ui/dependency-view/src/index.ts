import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const dependencyViewUi: UiToken = { name: "ui.dependency-view", version: "1.0.0" };

export function createDependencyView() {
  return uiPlugin(dependencyViewUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.dependency-view",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
