import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const readerRoleSwitcherUi: UiToken = { name: "ui.reader-role-switcher", version: "1.0.0" };

export function createReaderRoleSwitcher() {
  return uiPlugin(readerRoleSwitcherUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.reader-role-switcher",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
