import { useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiFieldLabelProps,
  UiFormProps,
  UiInputProps,
} from "@madarch/contract-ui";
import { SECTION_CLS, SECTION_TITLE_CLS } from "./layout.ts";
import { t } from "./messages.ts";

export function PairingForm({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Form = context.component<UiFormProps>("ui.form");
  const Label = context.component<UiFieldLabelProps>("ui.field-label");
  const Input = context.component<UiInputProps>("ui.input");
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
    <section className={SECTION_CLS}>
      <h2 className={SECTION_TITLE_CLS}>{t("pairing-title")}</h2>
      <Form onSubmit={(e) => void submit(e)}>
        <Label stacked small>
          {t("pairing-code")}
          <Input value={code} onChange={onCode} placeholder={t("pairing-code")} />
        </Label>
        <Button type="submit" size="sm" fit className="whitespace-nowrap" disabled={!code}>
          {t("pairing-approve")}
        </Button>
        {status ? (
          <p role="status" className="m-0 text-[var(--fs-small)] text-secondary">
            {status}
          </p>
        ) : null}
      </Form>
    </section>
  );
}
