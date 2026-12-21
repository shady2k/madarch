import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const shellUi: UiToken = { name: "ui.shell", version: "1.0.0" };

export function createShell() {
  return uiPlugin(shellUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.shell",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
