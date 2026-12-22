import { localization } from "@madarch/contract-i18n";
import { useSyncExternalStore } from "react";
import type { UiChoiceMenuProps, UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

const emptySubscribe = () => () => {};
const defaultLanguage = () => "en";

export default function LanguageSwitcher({ context }: UiReactComponentProps) {
  const runtime = localization();
  const language = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.language ?? defaultLanguage);
  if (!runtime) return null;
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <ChoiceMenu
      className="shell-language-slot !h-7 !w-7 !p-0 justify-center md:!w-auto md:!px-2.5 md:justify-between"
      compactIcon="globe"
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
