import { localization } from "@madarch/contract-i18n";
import { useSyncExternalStore, type ReactElement } from "react";
import { colorTheme, type UiButtonProps, type UiColorTheme, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

const emptySubscribe = () => () => {};
const defaultLanguage = () => "en";
const defaultTheme = (): UiColorTheme => "light";
const ROW_CLS =
  "grid grid-cols-[115px_1fr] items-center gap-1.5 border-b border-[var(--border-subtle)] py-4 min-[901px]:grid-cols-[minmax(128px,34%)_1fr] min-[901px]:gap-4";

function choiceLabel(code: string): string {
  if (code === "ru") return t("lang-ru");
  if (code === "en") return t("lang-en");
  return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
}

const pickBtn = (active: boolean) =>
  active ? "border-[var(--border-strong)] bg-[var(--surface-active)] text-ink" : "text-secondary hover:text-ink";

function ChoiceRow({
  context,
  label,
  value,
  options,
  disabled,
  onPick,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly value: string;
  readonly options: readonly (readonly [string, string])[];
  readonly disabled: boolean;
  readonly onPick: (code: string) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className={ROW_CLS}>
      <span className="text-[var(--fs-small)] text-secondary">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {options.map(([code, text]) => (
          <Button
            key={code}
            variant={value === code ? "outline" : "ghost"}
            size="sm"
            disabled={disabled}
            aria-pressed={value === code}
            className={pickBtn(value === code)}
            onClick={() => {
              onPick(code);
            }}
          >
            {text}
          </Button>
        ))}
      </div>
    </div>
  );
}

export function PersonalSettings({ context }: { readonly context: UiComponentContext }): ReactElement {
  const runtime = localization();
  const language = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.language ?? defaultLanguage);
  const theme = useSyncExternalStore(colorTheme.subscribe, colorTheme.read, defaultTheme);
  const langs = runtime?.languages() ?? ["ru", "en"];
  const pickTheme = (code: string) => {
    colorTheme.set(code === "dark" ? "dark" : "light");
  };
  return (
    <div role="tabpanel" className="pref-personal mt-5 max-w-[630px]">
      <h2 className="m-0 text-[var(--fs-h2)] font-semibold text-ink [font-family:var(--font-serif)]">
        {t("interface")}
      </h2>
      <p className="mb-2.5 mt-1 text-[var(--fs-body)] text-secondary">{t("personal-note")}</p>
      <ChoiceRow
        context={context}
        label={t("theme")}
        value={theme}
        options={[
          ["light", t("theme-light")],
          ["dark", t("theme-dark")],
        ]}
        disabled={false}
        onPick={pickTheme}
      />
      <ChoiceRow
        context={context}
        label={t("interface-language")}
        value={language}
        options={langs.map((code) => [code, choiceLabel(code)] as const)}
        disabled={!runtime}
        onPick={(code) => runtime?.select(code)}
      />
      {!runtime ? <p className="mt-3 text-[var(--fs-small)] text-secondary">{t("locale-unavailable")}</p> : null}
    </div>
  );
}
