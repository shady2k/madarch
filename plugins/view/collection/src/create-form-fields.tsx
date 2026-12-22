import type { Dictionaries } from "@madarch/contract-i18n";
import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiFieldLabelProps, UiFormProps } from "@madarch/contract-ui";
import { ownerFieldLabel, t } from "./messages.ts";
import { FieldControl } from "./field-control.tsx";
import type { ParsedSchema } from "./schema-form.ts";

interface FieldsProps {
  readonly context: UiComponentContext;
  readonly schema: ParsedSchema;
  readonly owner?: string;
  readonly locales?: Dictionaries;
  readonly draft: Readonly<Record<string, string>>;
  readonly saving: boolean;
  readonly checking: boolean;
  readonly onField: (name: string, next: string) => void;
  readonly onSubmit: (event: { preventDefault: () => void }) => void;
  readonly onCancel: () => void;
}

export function CreateFormFields(props: FieldsProps): ReactElement {
  const { context, schema, owner, locales, draft, saving, checking, onField, onSubmit, onCancel } = props;
  const Form = context.component<UiFormProps>("ui.form");
  const FieldLabel = context.component<UiFieldLabelProps>("ui.field-label");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Form onSubmit={onSubmit}>
      <div className="flex flex-col gap-3">
        {schema.fields.map((field) => {
          const label = ownerFieldLabel(owner ?? schema.prefix, locales, field.name);
          return (
            <FieldLabel key={field.name} stacked small emphasis>
              {field.required ? `${label} *` : label}
              <FieldControl
                context={context}
                prefix={schema.prefix}
                field={field}
                value={draft[field.name] ?? ""}
                onChange={(next) => {
                  onField(field.name, next);
                }}
              />
            </FieldLabel>
          );
        })}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="default" size="default" disabled={saving} disabledReason={t("saving")}>
            {saving ? t("saving") : checking ? t("check-write") : t("save")}
          </Button>
          <Button type="button" variant="outline" size="default" onClick={onCancel}>
            {t("cancel")}
          </Button>
        </div>
      </div>
    </Form>
  );
}
