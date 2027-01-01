import { templateConfigureOperation } from "@madarch/contract-workspace-state";
import { useState, type ReactElement } from "react";
import {
  createRequestId,
  type UiButtonProps,
  type UiCollectionMessageProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiFormActionsProps,
  type UiFormProps,
  type UiInputProps,
  type UiTextareaProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { TemplateInfo } from "./model.ts";
function EditorFields({
  context,
  title,
  description,
  onTitle,
  onDescription,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly description: string;
  readonly onTitle: (v: string) => void;
  readonly onDescription: (v: string) => void;
}): ReactElement {
  const FieldLabel = context.component<UiFieldLabelProps>("ui.field-label");
  const Input = context.component<UiInputProps>("ui.input");
  const Textarea = context.component<UiTextareaProps>("ui.textarea");
  return (
    <>
      <FieldLabel stacked small>
        <span>{t("template-title")}</span>
        <Input
          value={title}
          onChange={(e) => {
            onTitle(e.target.value);
          }}
        />
      </FieldLabel>
      <FieldLabel stacked small>
        <span>{t("template-description")}</span>
        <Textarea
          value={description}
          onChange={(e) => {
            onDescription(e.target.value);
          }}
        />
      </FieldLabel>
    </>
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
  const Form = p.context.component<UiFormProps>("ui.form");
  const Actions = p.context.component<UiFormActionsProps>("ui.form-actions");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Message = p.context.component<UiCollectionMessageProps>("ui.collection-message");
  return (
    <Form
      onSubmit={(e) => {
        e.preventDefault();
        void p.onSubmit();
      }}
    >
      <EditorFields
        context={p.context}
        title={p.title}
        description={p.description}
        onTitle={p.onTitle}
        onDescription={p.onDescription}
      />
      <Actions>
        <Button type="submit" size="sm">
          {t("save")}
        </Button>
      </Actions>
      {p.status ? <Message kind="message" text={p.status} className="text-secondary" /> : null}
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
    const committed = await templateConfigureOperation
      .call(
        { invoke: (name, input) => context.invoke(name, input, context.signal) },
        { requestId: createRequestId(), settings },
      )
      .catch(() => false);
    setStatus(committed ? t("template-saved") : t("template-save-failed"));
    if (committed) onSaved();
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
