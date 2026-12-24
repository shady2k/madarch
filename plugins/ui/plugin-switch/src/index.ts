import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const pluginSwitchUi: UiToken = { name: "ui.plugin-switch", version: "1.0.0" };

export function createPluginSwitch() {
  return uiPlugin(pluginSwitchUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.plugin-switch",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
