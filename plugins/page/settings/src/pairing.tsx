import { useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiFormActionsProps,
  UiFormFieldProps,
  UiFormLayoutProps,
  UiFormProps,
  UiInputProps,
  UiPageHeaderProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function PairingActions({
  context,
  disabled,
}: {
  readonly context: UiComponentContext;
  readonly disabled: boolean;
}): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions>
      <Button type="submit" size="sm" fit className="whitespace-nowrap" disabled={disabled}>
        {t("pairing-approve")}
      </Button>
    </Actions>
  );
}

export function PairingForm({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Form = context.component<UiFormProps>("ui.form");
  const Layout = context.component<UiFormLayoutProps>("ui.form-layout");
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const [status, setStatus] = useState("");
  const [code, setCode] = useState("");
  const onCode = (e: { target: { value: string } }) => {
    setCode(e.target.value);
  };
  const submit = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    try {
      await context.invoke("pairing.approve", { code }, context.signal);
      setStatus(t("pairing-saved"));
    } catch {
      setStatus(t("pairing-failed"));
    }
  };
  return (
    <section className="min-w-0">
      <PageHeader variant="section" title={t("pairing-title")} />
      <Form onSubmit={(e) => void submit(e)}>
        <Layout>
          <Field label={t("pairing-code")} placeholder={t("pairing-code")} hint={t("pairing-code-hint")}>
            <Input value={code} onChange={onCode} />
          </Field>
          <PairingActions context={context} disabled={!code} />
          {status ? (
            <p role="status" className="m-0 text-small text-secondary">
              {status}
            </p>
          ) : null}
        </Layout>
      </Form>
    </section>
  );
}
