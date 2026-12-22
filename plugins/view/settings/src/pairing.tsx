import { useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiFormProps, UiInputProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
export function PairingForm({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Form = context.component<UiFormProps>("ui.form");
  const Input = context.component<UiInputProps>("ui.input");
  const [status, setStatus] = useState("");
  const [code, setCode] = useState("");
  async function approve() {
    const r = await fetch("/api/pairing/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
      signal: context.signal,
    }).catch(() => undefined);
    setStatus(r?.ok ? t("pairing-saved") : t("pairing-failed"));
  }
  return (
    <Form
      onSubmit={(e) => {
        e.preventDefault();
        void approve();
      }}
    >
      <Input
        value={code}
        onChange={(e) => {
          setCode(e.target.value);
        }}
        aria-label={t("pairing-code")}
        placeholder={t("pairing-code")}
      />
      <Button type="submit" disabled={!code}>
        {t("pairing-approve")}
      </Button>
      <p role="status">{status}</p>
    </Form>
  );
}
