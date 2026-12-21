import { useRef, type ReactElement } from "react";
import type { UiButtonProps, UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

type Props = {
  text: string;
  index: number;
  gap?: boolean;
  proposed?: boolean;
  stale?: boolean;
  onOpen: (trigger: HTMLElement) => void;
};

export default function StatementLink({ context, props }: UiReactComponentProps<Props>): ReactElement | null {
  const trigger = useRef<HTMLButtonElement>(null);
  if (!props) return null;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      variant="link"
      size="content"
      className="statement-link"
      aria-haspopup="dialog"
      ref={trigger}
      onClick={() => {
        if (trigger.current) props.onOpen(trigger.current);
      }}
    >
      <span>{props.text}</span>
      <sup aria-hidden="true">[{props.index}]</sup>
      {props.proposed ? <span className="statement-gap">{t("proposed")}</span> : null}
      {props.stale ? <span className="statement-gap">{t("stale")}</span> : null}
      {props.gap ? <span className="statement-gap">{t("gap")}</span> : null}
    </Button>
  );
}
