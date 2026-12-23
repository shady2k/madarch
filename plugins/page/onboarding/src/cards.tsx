import { t } from "./messages.ts";
import { localization } from "@madarch/contract-i18n";
import { useState, useSyncExternalStore, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiChoiceMenuOption,
  UiChoiceMenuProps,
  UiComponentContext,
  UiFieldLabelProps,
  UiFormProps,
  UiInputProps,
} from "@madarch/contract-ui";

export interface WorkspaceSummary {
  readonly id: string;
  readonly name: string;
}
export interface TemplateSummary {
  readonly id: string;
  readonly title: string;
  readonly description: string;
}
interface CardBase {
  readonly busy: boolean;
  readonly onRun: (fn: () => Promise<void>) => void;
  readonly context: UiComponentContext;
}

function useCreateSubmit(c: UiComponentContext, onRun: CardBase["onRun"], payload: () => Record<string, unknown>) {
  return (event: { preventDefault: () => void }) => {
    event.preventDefault();
    onRun(async () => {
      await c.invoke("workspace.create", payload(), c.signal);
      c.reload?.();
    });
  };
}

const emptySubscribe = () => () => {};
const defaultLanguage = () => "en";

type TemplateProps = CardBase & { readonly templates: readonly TemplateSummary[] };

function useLanguages() {
  const runtime = localization();
  const uiLanguage = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.language ?? defaultLanguage);
  const [selectedLanguage, setSelectedLanguage] = useState<string>();
  const [translations, setTranslations] = useState<readonly string[]>([]);
  const contentLanguage = selectedLanguage ?? uiLanguage;
  const names = new Intl.DisplayNames([uiLanguage], { type: "language" });
  const options = (runtime?.languages() ?? [uiLanguage]).map((value) => ({ value, label: names.of(value) ?? value }));
  return {
    contentLanguage,
    setContentLanguage: setSelectedLanguage,
    translationLanguages: translations.filter((value) => value !== contentLanguage),
    options,
    toggleTranslation: (value: string) => {
      setTranslations((current) =>
        current.includes(value) ? current.filter((code) => code !== value) : [...current, value],
      );
    },
  };
}

function LanguageFields({ context, languages, busy }: LanguageFieldsProps): ReactElement {
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Label = context.component<UiFieldLabelProps>("ui.field-label");
  return (
    <>
      <Label stacked>
        {t("content-language")}
        <ChoiceMenu
          label={t("content-language")}
          value={languages.contentLanguage}
          options={languages.options}
          onChange={languages.setContentLanguage}
          testId="onboarding-content-language"
          disabledReason={busy ? t("working") : null}
        />
      </Label>
      {languages.options
        .filter(({ value }) => value !== languages.contentLanguage)
        .map((option) => (
          <TranslationToggle key={option.value} {...{ context, languages, busy, option }} />
        ))}
    </>
  );
}

type LanguageFieldsProps = Pick<CardBase, "context" | "busy"> & {
  readonly languages: ReturnType<typeof useLanguages>;
};

function TranslationToggle({
  context,
  busy,
  languages,
  option,
}: LanguageFieldsProps & {
  readonly option: UiChoiceMenuOption;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const selected = languages.translationLanguages.includes(option.value);
  return (
    <Button
      type="button"
      variant={selected ? "default" : "outline"}
      size="default"
      fit
      disabled={busy}
      disabledReason={t("working")}
      aria-pressed={selected}
      onClick={() => {
        languages.toggleTranslation(option.value);
      }}
    >
      {t("translate-into", { language: option.label })}
    </Button>
  );
}

const toOpts = (list: readonly TemplateSummary[]): UiChoiceMenuOption[] =>
  list.map((template) => ({
    value: template.id,
    label: template.description ? `${template.title} — ${template.description}` : template.title,
  }));

type CreateWorkspaceFormProps = CardBase & { readonly templates?: readonly TemplateSummary[] };

function CreateWorkspaceForm({ templates, busy, onRun, context }: CreateWorkspaceFormProps): ReactElement {
  const [templateId, setTemplateId] = useState(() => templates?.[0]?.id);
  const defaultName = templates === undefined ? t("my-workspace") : t("workspace");
  const [name, setName] = useState(() => templates?.[0]?.title ?? defaultName);
  const languages = useLanguages();
  const Form = context.component<UiFormProps>("ui.form");
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Input = context.component<UiInputProps>("ui.input");
  const Button = context.component<UiButtonProps>("ui.button");
  const submit = useCreateSubmit(context, onRun, () => ({
    name: name.trim() || defaultName,
    ...(templateId === undefined ? {} : { template: templateId }),
    contentLanguage: languages.contentLanguage,
    translationLanguages: languages.translationLanguages,
  }));
  return (
    <Form stacked onSubmit={submit}>
      {templates && templateId ? (
        <ChoiceMenu label={t("template")} value={templateId} options={toOpts(templates)} onChange={setTemplateId} />
      ) : null}
      <Input
        aria-label={t("workspace-name")}
        placeholder={t("workspace-name")}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
        }}
      />
      <LanguageFields context={context} languages={languages} busy={busy} />
      <Button type="submit" variant="default" size="default" fit disabled={busy} disabledReason={t("working")}>
        {t(templates === undefined ? "from-scratch" : "create-from-template")}
      </Button>
    </Form>
  );
}

export function BlankWorkspaceCard(props: CardBase): ReactElement {
  const Card = props.context.component("ui.card");
  return (
    <Card
      title={t("from-scratch")}
      description={t("an-empty-workspace-with-no-preset-entities")}
      content={<CreateWorkspaceForm {...props} />}
    />
  );
}

export function TemplateWorkspaceCard(props: TemplateProps): ReactElement {
  const content = props.templates.length ? (
    <CreateWorkspaceForm {...props} />
  ) : (
    <p className="m-0 text-small text-muted">{t("no-templates-found")}</p>
  );
  const Card = props.context.component("ui.card");
  return <Card title={t("from-template")} content={content} />;
}

function WorkspaceButton({ ws, busy, onRun, context }: CardBase & { readonly ws: WorkspaceSummary }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const open = () => {
    onRun(async () => {
      await context.invoke("workspace.open", { workspaceId: ws.id }, context.signal);
      context.reload?.();
    });
  };
  return (
    <Button
      type="button"
      variant="outline"
      size="default"
      fit
      disabled={busy}
      disabledReason={t("working")}
      onClick={open}
    >
      {t("open-name", { name: ws.name })}
    </Button>
  );
}

export function ExistingWorkspacesCard(
  props: CardBase & { readonly workspaces: readonly WorkspaceSummary[] },
): ReactElement {
  const content = !props.workspaces.length ? (
    <p className="m-0 text-small text-muted">{t("no-saved-workspaces-yet")}</p>
  ) : (
    <div className="flex flex-col gap-1">
      {props.workspaces.map((ws) => (
        <WorkspaceButton key={ws.id} ws={ws} busy={props.busy} onRun={props.onRun} context={props.context} />
      ))}
    </div>
  );
  const Card = props.context.component("ui.card");
  return <Card title={t("open-existing-workspace")} content={content} />;
}
