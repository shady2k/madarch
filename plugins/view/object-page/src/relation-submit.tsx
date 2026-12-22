import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { useRelationWrite } from "./relation-write.tsx";

type SubmitRowProps = {
  readonly context: UiComponentContext;
  readonly state: ReturnType<typeof useRelationWrite>;
  readonly label: string;
  readonly onCancel?: () => void;
};

export function RelationSubmitRow({ context, state, label, onCancel }: SubmitRowProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="submit" variant="default" size="default" disabled={state.saving} disabledReason={t("saving")}>
        {label}
      </Button>
      {onCancel ? (
        <Button type="button" variant="outline" size="default" onClick={onCancel}>
          {t("cancel")}
        </Button>
      ) : null}
    </div>
  );
}
