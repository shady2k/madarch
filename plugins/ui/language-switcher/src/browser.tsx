import { localization } from "@madarch/contract-i18n";
import { useSyncExternalStore } from "react";
import { ChoiceMenu } from "@madarch/ui-primitives";
import { t } from "./messages.ts";

const emptySubscribe = () => () => {};
const defaultLanguage = () => "en";

export default function LanguageSwitcher() {
  const runtime = localization();
  const language = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.language ?? defaultLanguage);
  if (!runtime) return null;
  return (
    <ChoiceMenu
      className="shell-language-slot !w-auto"
      testId="language-switcher"
      label={t("language")}
      value={language}
      options={runtime.languages().map((code) => ({
        value: code,
        label: new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code,
      }))}
      onChange={runtime.select}
    />
  );
}
