import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const pluginDirectoryUi: UiToken = { name: "ui.plugin-directory", version: "1.0.0" };

export function createPluginDirectory() {
  return uiPlugin(pluginDirectoryUi, {
    slot: "component",
    version: "1.0.0",
    componentId: "ui.plugin-directory",
    framework: "react",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
  });
}
