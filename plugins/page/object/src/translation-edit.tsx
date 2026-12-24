import { useState, type ReactElement } from "react";
import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiFormActionsProps,
  UiFormFieldProps,
  UiFormLayoutProps,
  UiFormProps,
  UiInputProps,
  UiTextareaProps,
} from "@madarch/contract-ui";
import { fieldLabel, t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import { buildWritePayload, sendManualTranslation } from "./translation-write.ts";

const sourceString = (loaded: LoadedObjectModel, name: string): string => {
  const value = loaded.rawEntity[name];
  return typeof value === "string" ? value : "";
};

const editableTranslationFields = (loaded: LoadedObjectModel): readonly string[] =>
  loaded.translation.translatableFields.filter((name) => typeof loaded.rawEntity[name] === "string");

const initialDraft = (loaded: LoadedObjectModel, fields: readonly string[]): Record<string, string> =>
  Object.fromEntries(fields.map((name) => [name, loaded.translation.rawEntries[name]?.value ?? ""]));

function useTranslationDraft(
  ctx: UiComponentContext,
  loaded: LoadedObjectModel,
  fields: readonly string[],
  onSaved: () => void,
) {
  const [draft, setDraft] = useState(() => initialDraft(loaded, fields));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const targetLang = loaded.translation.targetLang;
    if (!targetLang) return;
    setBusy(true);
    setError(null);
    try {
      const payload = await buildWritePayload(loaded, fields, draft);
      if (!payload.changed) {
        setError(t("translation-no-changes"));
        return;
      }
      const err = await sendManualTranslation(ctx, loaded, targetLang, payload.fields);
      if (err) setError(err);
      else onSaved();
    } catch {
      setError(t("translation-failed"));
    } finally {
      setBusy(false);
    }
  };
  return { draft, setDraft, busy, error, submit };
}

function TranslationFieldControl(p: {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly source: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const handle = (e: { readonly target: { readonly value: string } }) => {
    p.onChange(e.target.value);
  };
  if (p.source.includes("\n") || p.source.length > 100) {
    const Textarea = p.context.component<UiTextareaProps>("ui.textarea");
    return <Textarea value={p.value} rows={3} onChange={handle} />;
  }
  const Input = p.context.component<UiInputProps>("ui.input");
  return <Input type="text" value={p.value} onChange={handle} />;
}

function TranslationFieldRow(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly name: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
}): ReactElement {
  const Field = p.context.component<UiFormFieldProps>("ui.form-field");
  const source = sourceString(p.loaded, p.name);
  return (
    <Field
      label={fieldLabel(p.name, p.loaded.binding.owner, p.loaded.binding.collection.locales)}
      placeholder={t("translation-placeholder")}
      hint={t("translation-source-hint", { text: source })}
    >
      <TranslationFieldControl context={p.context} value={p.value} source={source} onChange={p.onChange} />
    </Field>
  );
}

function TranslationSave({
  context,
  busy,
}: {
  readonly context: UiComponentContext;
  readonly busy: boolean;
}): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions>
      <Button type="submit" variant="outline" size="default" fit disabled={busy}>
        {busy ? t("saving") : t("save-translation")}
      </Button>
    </Actions>
  );
}

function TranslationFormBody(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly fields: readonly string[];
  readonly onSaved: () => void;
}): ReactElement {
  const s = useTranslationDraft(p.context, p.loaded, p.fields, p.onSaved);
  const Form = p.context.component<UiFormProps>("ui.form");
  const Layout = p.context.component<UiFormLayoutProps>("ui.form-layout");
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  const onSubmit = (e: { readonly preventDefault: () => void }) => {
    e.preventDefault();
    if (!s.busy) void s.submit();
  };
  return (
    <div className="flex flex-col gap-3">
      {s.error ? <Alert variant="problem">{s.error}</Alert> : null}
      <Form onSubmit={onSubmit}>
        <Layout>
          {p.fields.map((name) => (
            <TranslationFieldRow
              key={name}
              context={p.context}
              loaded={p.loaded}
              name={name}
              value={s.draft[name] ?? ""}
              onChange={(next) => {
                if (!s.busy) s.setDraft((prev) => ({ ...prev, [name]: next }));
              }}
            />
          ))}
          <TranslationSave context={p.context} busy={s.busy} />
        </Layout>
      </Form>
    </div>
  );
}

export function TranslationEditForm(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly onSaved: () => void;
}): ReactElement | null {
  const targetLang = p.loaded.translation.targetLang;
  const fields = editableTranslationFields(p.loaded);
  if (!targetLang || !fields.length) return null;
  const Card = p.context.component("ui.card");
  return (
    <Card
      title={t("edit-translation", { lang: targetLang })}
      content={<TranslationFormBody context={p.context} loaded={p.loaded} fields={fields} onSaved={p.onSaved} />}
    />
  );
}
