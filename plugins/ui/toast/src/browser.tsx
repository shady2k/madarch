import { useEffect, useState, type ReactElement } from "react";
import {
  subscribeToToastDismiss,
  subscribeToToasts,
  type UiButtonProps,
  type UiReactComponentProps,
  type UiToast,
} from "@madarch/contract-ui";
import { messages } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

const t = messages("ui.toast", { en, ru });

export default function ToastPlugin({ context }: UiReactComponentProps): ReactElement {
  const [toast, setToast] = useState<UiToast>();
  useEffect(() => {
    const offShow = subscribeToToasts(setToast);
    const offDismiss = subscribeToToastDismiss((id) => {
      setToast((current) => (!current ? current : id === undefined || current.id === id ? undefined : current));
    });
    return () => {
      offShow();
      offDismiss();
    };
  }, []);
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="ui-toast-viewport" data-testid="ui-toast" data-toast-placement={toast?.placement}>
      <div className={toast ? "ui-toast" : undefined}>
        <div className="min-w-0 flex-1">
          <div role="status">{toast?.variant !== "alert" && toast?.message}</div>
          <div role="alert">{toast?.variant === "alert" && toast.message}</div>
        </div>
        {toast && (
          <Button
            type="button"
            variant="outline"
            className="shrink-0 whitespace-nowrap"
            onClick={() => {
              setToast(undefined);
            }}
          >
            {t("dismiss")}
          </Button>
        )}
      </div>
    </div>
  );
}
