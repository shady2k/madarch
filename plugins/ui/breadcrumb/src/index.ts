import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const breadcrumbUi: UiToken = { name: "ui.breadcrumb.v1" };
export function createBreadcrumb() {
  return uiPlugin(breadcrumbUi, {
    slot: "component.v1",
    componentId: "ui.breadcrumb",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
