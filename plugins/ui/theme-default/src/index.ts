import { uiPlugin, type UiToken } from "@madarch/contract-ui";

import css from "./styles/index.css" with { type: "text" };
import charts from "./styles/charts.css" with { type: "text" };
import fonts from "./styles/fonts.css" with { type: "text" };
import tokens from "./styles/tokens.css" with { type: "text" };

import monoItalic from "./fonts/GeistMonoVariable-Italic.woff2" with { type: "file" };
import mono from "./fonts/GeistMonoVariable.woff2" with { type: "file" };
import sansItalic from "./fonts/GeistVariable-Italic.woff2" with { type: "file" };
import sans from "./fonts/GeistVariable.woff2" with { type: "file" };
import serifItalic from "./fonts/SourceSerif4Variable-Italic.woff2" with { type: "file" };
import serif from "./fonts/SourceSerif4Variable-Roman.woff2" with { type: "file" };

export const themeDefaultUi: UiToken = { name: "ui.theme-default", version: "1.0.0" };

export function createThemeDefault() {
  return uiPlugin(themeDefaultUi, {
    slot: "theme",
    version: "1.0.0",
    themeId: "default",
    css,
    stylesheets: { "./charts.css": charts, "./fonts.css": fonts, "./tokens.css": tokens },
    fonts: {
      "GeistMonoVariable-Italic.woff2": Bun.file(monoItalic, { type: "font/woff2" }),
      "GeistMonoVariable.woff2": Bun.file(mono, { type: "font/woff2" }),
      "GeistVariable-Italic.woff2": Bun.file(sansItalic, { type: "font/woff2" }),
      "GeistVariable.woff2": Bun.file(sans, { type: "font/woff2" }),
      "SourceSerif4Variable-Italic.woff2": Bun.file(serifItalic, { type: "font/woff2" }),
      "SourceSerif4Variable-Roman.woff2": Bun.file(serif, { type: "font/woff2" }),
    },
  });
}
