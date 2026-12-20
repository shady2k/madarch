import { localization } from "@madarch/contract-i18n";
import { ChoiceMenu } from "@madarch/ui-primitives";
import { t } from "./messages.ts";

export default function LanguageSwitcher() {
  const runtime = localization();
  if (!runtime) return null;
  return (
    <ChoiceMenu
      className="shell-language-slot !w-auto"
      testId="language-switcher"
      label={t("language")}
      value={runtime.language()}
      options={runtime.languages().map((code) => ({
        value: code,
        label: new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code,
      }))}
      onChange={runtime.select}
    />
  );
}
