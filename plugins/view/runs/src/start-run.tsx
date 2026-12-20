import { useState, type ReactElement } from "react";
import type { UiAlertProps, UiButtonProps, UiComponentContext, UiFormProps, UiInputProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

function useStartRun(context: UiComponentContext) {
  const [revision, setRevision] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const submit = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setNotice("");
    void context
      .invoke("fill.run", { source: { revision: revision.trim() || "HEAD" } }, context.signal)
      .then(
        () => {
          setNotice(t("run-finished"));
        },
        () => {
          setNotice(t("run-request-failed"));
        },
      )
      .finally(() => {
        setPending(false);
      });
  };
  return { revision, setRevision, pending, notice, submit };
}

export function StartRun({ context }: { readonly context: UiComponentContext }): ReactElement | null {
  const { revision, setRevision, pending, notice, submit } = useStartRun(context);
  const Button = context.component<UiButtonProps>("ui.button");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Form = context.component<UiFormProps>("ui.form");
  const Input = context.component<UiInputProps>("ui.input");
  if (!context.operations.some(({ name }) => name === "fill.run")) return null;
  return (
    <div className="mb-4">
      <Form onSubmit={submit}>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={t("source-revision")}
            placeholder={t("source-revision")}
            value={revision}
            onChange={(event) => {
              setRevision(event.target.value);
            }}
          />
          <Button type="submit" disabled={pending}>
            {pending ? t("starting") : t("start-run")}
          </Button>
        </div>
      </Form>
      {notice ? <Alert>{notice}</Alert> : null}
    </div>
  );
}
