import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiServerFolderPickerProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

type FooterProps = {
  readonly context: UiComponentContext;
  readonly props: UiServerFolderPickerProps;
  readonly current: string | null;
};

export function PickerFooter({ context, props, current }: FooterProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const disabled = Boolean(props.disabled) || Boolean(props.busy) || !current;
  return (
    <footer className="sf-footer">
      <div className="sf-footer-path">
        <span className="sf-footer-label">{t("path")}</span>
        <span className="sf-footer-value" data-testid="source-folder-current">
          {current ?? t("roots")}
        </span>
      </div>
      <div className="sf-footer-actions">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            props.onOpenChange(false);
          }}
        >
          {t("cancel")}
        </Button>
        <Button
          type="button"
          disabled={disabled}
          data-testid="source-folder-select"
          onClick={() => {
            if (current) props.onSelect(current);
          }}
        >
          {t("select")}
        </Button>
      </div>
    </footer>
  );
}
