import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const navigationUi: UiToken = { name: "ui.navigation", version: "1.0.0" };

export function createNavigation() {
  const entry = new URL("./browser.tsx", import.meta.url).pathname;
  return uiPlugin(navigationUi, [
    { slot: "component", version: "1.0.0", componentId: "ui.navigation", framework: "react", entry },
    { slot: "component", version: "1.0.0", componentId: "ui.navigation-heading", framework: "react", entry },
    { slot: "component", version: "1.0.0", componentId: "ui.project-navigation", framework: "react", entry },
  ]);
}
