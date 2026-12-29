import { localization, messages } from "@madarch/contract-i18n";
import { useSyncExternalStore, type ReactElement } from "react";
import {
  colorTheme,
  type UiButtonProps,
  type UiColorTheme,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReaderRoleState,
  type UiRoleSet,
  readerRole,
  resolveRole,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
const emptySubscribe = () => () => {};
const defaultLanguage = () => "en";
const defaultTheme = (): UiColorTheme => "light";
const defaultRoleState = (): UiReaderRoleState => ({ role: null, chosen: true });
const ROW_CLS =
  "grid grid-cols-[115px_1fr] items-center gap-1.5 border-b border-[var(--border-subtle)] py-4 min-[901px]:grid-cols-[minmax(128px,34%)_1fr] min-[901px]:gap-4";
function choiceLabel(code: string): string {
  if (code === "ru") return t("lang-ru");
  if (code === "en") return t("lang-en");
  return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
}
function ChoiceRow({
  context,
  label,
  description,
  value,
  options,
  disabled,
  onPick,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly description?: string;
  readonly value: string;
  readonly options: readonly (readonly [string, string])[];
  readonly disabled: boolean;
  readonly onPick: (code: string) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className={ROW_CLS}>
      <span className="text-small text-secondary">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {options.map(([code, text]) => (
          <Button
            key={code}
            variant={value === code ? "default" : "outline"}
            size="sm"
            disabled={disabled}
            aria-pressed={value === code}
            onClick={onPick.bind(null, code)}
          >
            {text}
          </Button>
        ))}
      </div>
      {description ? <p className="col-start-2 m-0 text-small text-secondary">{description}</p> : null}
    </div>
  );
}
function ThemeChoice({ context }: { readonly context: UiComponentContext }): ReactElement {
  const theme = useSyncExternalStore(colorTheme.subscribe, colorTheme.read, defaultTheme);
  const pickTheme = (code: string) => {
    colorTheme.set(code === "dark" ? "dark" : "light");
  };
  return (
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
  );
}

function LanguageChoice({ context }: { readonly context: UiComponentContext }): ReactElement {
  const runtime = localization();
  const language = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.language ?? defaultLanguage);
  const langs = runtime?.languages() ?? ["ru", "en"];
  return (
    <>
      <ChoiceRow
        context={context}
        label={t("interface-language")}
        description={t("interface-language-desc")}
        value={language}
        options={langs.map((code) => [code, choiceLabel(code)] as const)}
        disabled={!runtime}
        onPick={(code) => runtime?.select(code)}
      />
      {!runtime ? <p className="mt-3 text-small text-secondary">{t("locale-unavailable")}</p> : null}
    </>
  );
}

function RoleChoice({
  context,
  roles,
}: {
  readonly context: UiComponentContext;
  readonly roles?: UiRoleSet | undefined;
}): ReactElement | null {
  const roleState = useSyncExternalStore(readerRole.subscribe, readerRole.read, defaultRoleState);
  if (!roles) return null;
  const text = messages(roles.presentation.namespace, roles.presentation.locales);
  const options = roles.roles.map((role) => [role.id, text(role.labelKey)] as const);
  return (
    <ChoiceRow
      context={context}
      label={t("reading-role")}
      value={resolveRole(roles, roleState.role).id}
      options={options}
      disabled={false}
      onPick={readerRole.set}
    />
  );
}

export function PersonalSettings({
  context,
  roles,
  headingId,
}: {
  readonly context: UiComponentContext;
  readonly roles?: UiRoleSet;
  readonly headingId: string;
}): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <div className="pref-personal max-w-[630px]">
      <PageHeader id={headingId} title={t("interface")} description={t("personal-note")} className="mb-2.5" />
      <ThemeChoice context={context} />
      <LanguageChoice context={context} />
      <RoleChoice context={context} roles={roles} />
    </div>
  );
}
