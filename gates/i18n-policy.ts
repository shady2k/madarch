export const LOCALIZATION = "packages/contracts/localization";
export const I18N = "packages/contracts/i18n";

export const i18nPluginSpecs = (UI: string, API: string) =>
  [
    [
      I18N,
      "@madarch/contract-i18n",
      "LanguageCode,Dictionary,Dictionaries,Values,Localization,installLocalization,localization,messages,enumLabel,entityLabelKeys,missingEntityLabels,lookupLabel,missingLabel,declaredValueLabel,translateDefault,isLocaleOverlay,metadataTitle,recordTitle,catalogTitle",
      "",
    ],
    [
      LOCALIZATION,
      "@madarch/contract-localization",
      "localizationAssetPath,localizationAssets,BrowserLocalization,registerLocalization,startLocalization,mountLocalization",
      `${I18N},${API}`,
    ],
    [
      "plugins/platform/i18n",
      "@madarch/plugin-i18n",
      "createI18n",
      `${I18N},${LOCALIZATION},${API}`,
      { i18next: "25.8.18" },
    ],
    [
      "plugins/ui/language-switcher",
      "@madarch/plugin-language-switcher",
      "createLanguageSwitcher,languageSwitcherUi",
      UI,
      { react: "19.3.0" },
    ],
  ] as const;

export const appEntrypoint = (APP: string) => ({
  entry: `${APP}/src/main.ts`,
  exports: undefined,
  externalFileOnly: { "node:fs": `${APP}/src/telemetry.ts` },
});
