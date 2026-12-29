import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export function Discussion({
  context,
  copy,
}: {
  readonly context: UiComponentContext;
  readonly copy: string;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      <h2 className="m-0 text-small font-semibold text-ink">{t("discussion")}</h2>
      <pre className="m-0 mt-2 max-h-48 min-h-0 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-card)] border border-line bg-[var(--surface-code)] p-3 font-mono text-meta text-ink">
        {copy}
      </pre>
      <p className="m-0 mt-2 text-meta text-muted">{t("privacy")}</p>
      <Button variant="default" size="default" className="mt-3 w-full shrink-0 justify-center" copyValue={copy}>
        {t("copy")}
      </Button>
    </>
  );
}
