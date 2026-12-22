import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const breadcrumbUi: UiToken = { name: "ui.breadcrumb", version: "1.0.0" };
export function createBreadcrumb() {
  return uiPlugin(breadcrumbUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.breadcrumb",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
