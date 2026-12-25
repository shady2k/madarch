import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const dropdownMenuUi: UiToken = { name: "ui.dropdown-menu", version: "1.0.0" };

export function createDropdownMenu() {
  return uiPlugin(dropdownMenuUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.dropdown-menu",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
