import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const themeDefaultUi: UiToken = { name: "ui.theme-default", version: "1.0.0" };

export function createThemeDefault() {
  return uiPlugin(themeDefaultUi, {
    slot: "theme",
    version: "1.0.0",
    themeId: "default",
    cssEntry: new URL("./styles/index.css", import.meta.url).pathname,
    assetsDir: new URL("./fonts", import.meta.url).pathname,
  });
}
