export const I18N = "packages/contracts/i18n";

export const i18nPluginSpecs = (UI: string) =>
  [
    [
      I18N,
      "@madarch/contract-i18n",
      "LanguageCode,Dictionary,Dictionaries,Values,Localization,installLocalization,localization,messages,enumLabel,translateDefault",
      "",
    ],
    ["plugins/platform/i18n", "@madarch/plugin-i18n", "localizationEntry", I18N, { i18next: "25.8.18" }],
    [
      "plugins/ui/language-switcher",
      "@madarch/plugin-language-switcher",
      "createLanguageSwitcher,languageSwitcherUi",
      UI + ",packages/ui-primitives",
      { react: "19.3.0" },
    ],
  ] as const;

export const appEntrypoint = (APP: string) => ({
  entry: `${APP}/src/main.ts`,
  exports: undefined,
  externalFileOnly: { "node:fs": `${APP}/src/telemetry.ts` },
});
