import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const skeletonUi: UiToken = { name: "ui.skeleton", version: "1.0.0" };

export function createSkeleton() {
  return uiPlugin(skeletonUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.skeleton",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
