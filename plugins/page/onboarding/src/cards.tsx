import {
  workspaceCreateOperation,
  workspaceOpenOperation,
  type WorkspaceCreateRequest,
} from "@madarch/contract-workspace-state";
import { t } from "./messages.ts";
import { localization } from "@madarch/contract-i18n";
import { useState, useSyncExternalStore, type ReactElement } from "react";
import {
  staticCollection,
  text,
  type UiCollectionViewProps,
  type UiButtonProps,
  type UiChoiceMenuOption,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiFormActionsProps,
  type UiFormProps,
  type UiInputProps,
  type JsonObject,
} from "@madarch/contract-ui";
import { templateDescription, templateTitle, type TemplateSummary, type WorkspaceSummary } from "./data.ts";

export type { TemplateSummary, WorkspaceSummary } from "./data.ts";
interface CardBase {
  readonly busy: boolean;
  readonly onRun: (fn: () => Promise<void>) => void;
  readonly onCreated?: (workspace: JsonObject) => void;
  readonly context: UiComponentContext;
}

function useCreateSubmit(
  c: UiComponentContext,
  base: Pick<CardBase, "onRun" | "onCreated">,
  payload: () => WorkspaceCreateRequest,
) {
  return (event: { preventDefault: () => void }) => {
    event.preventDefault();
    base.onRun(async () => {
      // Creating a workspace invalidates the old page before the operation returns.
      const input = payload();
      const signal = AbortSignal.timeout(120_000);
      const committed = await workspaceCreateOperation.call(
        { invoke: (name, params) => c.invoke(name, params, signal) },
        input,
      );
      if (!committed) throw new Error(t("action-failed"));
      if (base.onCreated) base.onCreated(input);
      else c.reload?.();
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
    uiLanguage,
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
      className="h-auto min-h-[var(--control-page)] max-w-full whitespace-normal py-1.5 text-left"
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

const toOpts = (list: readonly TemplateSummary[], language: string): UiChoiceMenuOption[] =>
  list.map((template) => {
    const description = templateDescription(template, language);
    return {
      value: template.id,
      label: templateTitle(template, language),
      ...(description ? { description } : {}),
    };
  });

type CreateWorkspaceFormProps = CardBase & { readonly templates?: readonly TemplateSummary[] };

function TemplateField({
  templates,
  templateId,
  language,
  onChange,
  context,
}: {
  readonly templates: readonly TemplateSummary[];
  readonly templateId: string;
  readonly language: string;
  readonly onChange: (value: string) => void;
  readonly context: UiComponentContext;
}): ReactElement {
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <ChoiceMenu
      label={t("template")}
      value={templateId}
      options={toOpts(templates, language)}
      onChange={onChange}
      className="sm:w-80"
      testId="onboarding-template"
    />
  );
}

function useTemplateName(templates: readonly TemplateSummary[] | undefined, language: string) {
  const [templateId, setTemplateId] = useState(() => templates?.[0]?.id);
  const [customName, setCustomName] = useState<string | null>(null);
  const selected = templates?.find((item) => item.id === templateId);
  const defaultName = templates === undefined ? t("my-workspace") : t("workspace");
  const fallbackName = selected ? templateTitle(selected, language) : defaultName;
  return { templateId, setTemplateId, name: customName ?? fallbackName, setCustomName, fallbackName };
}

function CreateWorkspaceSubmit({
  context,
  busy,
  label,
}: {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly label: string;
}): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions>
      <Button type="submit" variant="default" size="default" fit disabled={busy} disabledReason={t("working")}>
        {label}
      </Button>
    </Actions>
  );
}

function CreateWorkspaceForm({ templates, busy, onRun, onCreated, context }: CreateWorkspaceFormProps): ReactElement {
  const languages = useLanguages();
  const state = useTemplateName(templates, languages.uiLanguage);
  const Form = context.component<UiFormProps>("ui.form");
  const Input = context.component<UiInputProps>("ui.input");
  const submit = useCreateSubmit(context, { onRun, ...(onCreated ? { onCreated } : {}) }, () => ({
    name: state.name.trim() || state.fallbackName,
    ...(state.templateId === undefined ? {} : { template: state.templateId }),
    contentLanguage: languages.contentLanguage,
    translationLanguages: languages.translationLanguages,
  }));
  return (
    <Form stacked onSubmit={submit}>
      {templates && state.templateId ? (
        <TemplateField
          templates={templates}
          templateId={state.templateId}
          language={languages.uiLanguage}
          onChange={state.setTemplateId}
          context={context}
        />
      ) : null}
      <Input
        aria-label={t("workspace-name")}
        placeholder={t("workspace-name")}
        value={state.name}
        onChange={(e) => {
          state.setCustomName(e.target.value);
        }}
      />
      <LanguageFields context={context} languages={languages} busy={busy} />
      <CreateWorkspaceSubmit
        context={context}
        busy={busy}
        label={t(templates === undefined ? "from-scratch" : "create-from-template")}
      />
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

export function ExistingWorkspacesCard(
  props: CardBase & { readonly workspaces: readonly WorkspaceSummary[] },
): ReactElement {
  const { context, workspaces, onRun, busy } = props;
  const Card = context.component("ui.card");
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  const rows = workspaces.map(({ id, name }) => ({ id, name }));
  const content = (
    <Collection
      {...staticCollection({ entityKind: "page", id: "onboarding-workspaces" }, rows, [
        { key: "name", label: t("open-existing-workspace") },
      ])}
      empty={{ title: t("no-saved-workspaces-yet") }}
      rowControls={(row) => ({
        actions: [
          {
            id: "open",
            label: t("open-name", { name: text(row.name) }),
            disabled: busy,
            onClick: () => {
              onRun(async () => {
                if (typeof row.id !== "string") return;
                await workspaceOpenOperation.call(
                  { invoke: (name, input) => context.invoke(name, input, context.signal) },
                  { workspaceId: row.id },
                );
                context.reload?.();
              });
            },
          },
        ],
      })}
    />
  );
  return <Card title={t("open-existing-workspace")} content={content} />;
}
