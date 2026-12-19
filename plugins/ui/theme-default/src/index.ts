import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const themeDefaultUi: UiToken = { name: "ui.theme-default.v1" };

export function createThemeDefault() {
  return uiPlugin(themeDefaultUi, {
    slot: "theme.v1",
    themeId: "default",
    cssEntry: new URL("./styles/index.css", import.meta.url).pathname,
  });
}
