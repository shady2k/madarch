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
import { SECTION_CLS } from "./layout.ts";
import { t } from "./messages.ts";

async function approvePairing(
  context: UiComponentContext,
  code: string,
  setStatus: (value: string) => void,
): Promise<void> {
  try {
    await context.invoke("pairing.approve", { code }, context.signal);
    setStatus(t("pairing-saved"));
  } catch {
    setStatus(t("pairing-failed"));
  }
}

function PairingStatus({ status }: { readonly status: string }): ReactElement | null {
  if (!status) return null;
  return (
    <p role="status" className="m-0 text-small text-secondary">
      {status}
    </p>
  );
}

function PairingFields({
  context,
  code,
  status,
  onCode,
  onSubmit,
}: {
  readonly context: UiComponentContext;
  readonly code: string;
  readonly status: string;
  readonly onCode: (value: string) => void;
  readonly onSubmit: (event: { preventDefault: () => void }) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Form = context.component<UiFormProps>("ui.form");
  const Layout = context.component<UiFormLayoutProps>("ui.form-layout");
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Form onSubmit={onSubmit}>
      <Layout>
        <Field label={t("pairing-code")} placeholder={t("pairing-code")}>
          <Input
            value={code}
            onChange={(event) => {
              onCode(event.target.value);
            }}
          />
        </Field>
        <Actions>
          <Button type="submit" size="sm" fit className="whitespace-nowrap" disabled={!code}>
            {t("pairing-approve")}
          </Button>
        </Actions>
        <PairingStatus status={status} />
      </Layout>
    </Form>
  );
}

export function PairingForm({ context }: { readonly context: UiComponentContext }): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const [status, setStatus] = useState("");
  const [code, setCode] = useState("");
  return (
    <section className={SECTION_CLS}>
      <PageHeader variant="section" title={t("pairing-title")} />
      <PairingFields
        context={context}
        code={code}
        status={status}
        onCode={setCode}
        onSubmit={(event) => {
          event.preventDefault();
          void approvePairing(context, code, setStatus);
        }}
      />
    </section>
  );
}
