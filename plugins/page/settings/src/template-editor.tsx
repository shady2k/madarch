import { useState, type ReactElement } from "react";
import {
  createRequestId,
  invokeFormWrite,
  type UiButtonProps,
  type UiComponentContext,
  type UiFormActionsProps,
  type UiFormFieldProps,
  type UiFormLayoutProps,
  type UiFormProps,
  type UiInputProps,
  type UiTextareaProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { TemplateInfo } from "./model.ts";
function TitleField({
  context,
  title,
  titleError,
  onTitle,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly titleError: string | undefined;
  readonly onTitle: (value: string) => void;
}): ReactElement {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Field
      label={t("template-title")}
      placeholder={t("template-title-placeholder")}
      hint={t("template-title-hint")}
      {...(titleError !== undefined ? { error: titleError } : {})}
    >
      <Input
        value={title}
        onChange={(e) => {
          onTitle(e.target.value);
        }}
      />
    </Field>
  );
}

function DescriptionField({
  context,
  description,
  onDescription,
}: {
  readonly context: UiComponentContext;
  readonly description: string;
  readonly onDescription: (value: string) => void;
}): ReactElement {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Textarea = context.component<UiTextareaProps>("ui.textarea");
  return (
    <Field
      label={t("template-description")}
      placeholder={t("template-description-placeholder")}
      hint={t("template-description-hint")}
    >
      <Textarea
        value={description}
        onChange={(e) => {
          onDescription(e.target.value);
        }}
      />
    </Field>
  );
}

function EditorActions({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions>
      <Button type="submit" size="sm">
        {t("save")}
      </Button>
    </Actions>
  );
}

function EditorStatus({ status }: { readonly status: string }): ReactElement | null {
  if (!status) return null;
  return (
    <p role="status" className="m-0 text-small text-secondary">
      {status}
    </p>
  );
}

function EditorForm(p: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly description: string;
  readonly status: string;
  readonly onTitle: (v: string) => void;
  readonly onDescription: (v: string) => void;
  readonly onSubmit: () => Promise<void>;
}): ReactElement {
  const [submitted, setSubmitted] = useState(false);
  const Form = p.context.component<UiFormProps>("ui.form");
  const Layout = p.context.component<UiFormLayoutProps>("ui.form-layout");
  const titleError = submitted && p.title.trim() === "" ? t("template-title-required") : undefined;
  return (
    <Form
      onSubmit={(e) => {
        e.preventDefault();
        setSubmitted(true);
        if (p.title.trim()) void p.onSubmit();
      }}
    >
      <Layout>
        <TitleField
          context={p.context}
          title={p.title}
          titleError={titleError}
          onTitle={p.onTitle}
        />
        <DescriptionField context={p.context} description={p.description} onDescription={p.onDescription} />
        <EditorActions context={p.context} />
        <EditorStatus status={p.status} />
      </Layout>
    </Form>
  );
}
export function TemplateEditor({
  context,
  template,
  onSaved,
}: {
  readonly context: UiComponentContext;
  readonly template: TemplateInfo;
  readonly onSaved: () => void;
}): ReactElement {
  const Disclosure = context.component("ui.disclosure");
  const [title, setTitle] = useState(template.title);
  const [description, setDescription] = useState(template.description);
  const [status, setStatus] = useState("");
  const submit = async () => {
    const settings = { title: title.trim(), description: description.trim() };
    const outcome = await invokeFormWrite(() =>
      context.invoke("template.configure", { requestId: createRequestId(), settings }, context.signal),
    );
    setStatus(outcome === "committed" ? t("template-saved") : t("template-save-failed"));
    if (outcome === "committed") onSaved();
  };
  return (
    <div className="mt-3">
      <Disclosure label={t("template-settings")}>
        <EditorForm
          context={context}
          title={title}
          description={description}
          status={status}
          onTitle={setTitle}
          onDescription={setDescription}
          onSubmit={submit}
        />
      </Disclosure>
    </div>
  );
}
