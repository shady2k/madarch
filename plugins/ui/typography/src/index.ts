import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const typographyUi: UiToken = { name: "ui.typography", version: "1.0.0" };

export function createTypography() {
  return uiPlugin(typographyUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.typography",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
