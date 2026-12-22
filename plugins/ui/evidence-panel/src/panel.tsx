import { useEffect, useRef, useState, type ReactElement } from "react";
import type { UiButtonProps, UiReactComponentProps, UiSheetProps } from "@madarch/contract-ui";
import type { Source, Statement } from "./data.ts";
import { SourceDetails, StatementDetails } from "./details.tsx";
import { t } from "./messages.ts";
export type Selection = { row: Statement; trigger: HTMLElement };
type Open = { source: Extract<Source, { restricted: false }>; trigger: HTMLElement };
function useFocus(open: Open | undefined) {
  const restore = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open || !restore.current) return;
    restore.current.focus({ preventScroll: true });
    restore.current = null;
  }, [open]);
  return restore;
}
type PanelProps = { context: UiReactComponentProps["context"]; selected: Selection | null; close: () => void };
export function Panel({ context, selected, close }: PanelProps): ReactElement {
  const [open, setOpen] = useState<Open>();
  const restore = useFocus(open);
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  const trigger = useRef<HTMLElement | null>(null);
  if (selected) trigger.current = selected.trigger;
  const back = () => {
    if (open) restore.current = open.trigger;
    setOpen(undefined);
  };
  const changeOpen = (open: boolean) => {
    if (open) return;
    restore.current = null;
    setOpen(undefined);
    close();
  };
  return (
    <Sheet
      open={Boolean(selected)}
      side="right"
      title={t("title")}
      className="evidence-panel"
      closeLabel={t("return-to-text")}
      showCloseLabel
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        trigger.current?.focus({ preventScroll: true });
      }}
      onOpenChange={changeOpen}
    >
      {open ? <Back context={context} onBack={back} /> : null}
      {open ? <SourceDetails context={context} source={open.source} /> : null}
      {selected ? (
        <div hidden={Boolean(open)}>
          <StatementDetails key={selected.row.id} context={context} row={selected.row} onSource={setOpen} />
        </div>
      ) : null}
    </Sheet>
  );
}

function Back({ context, onBack }: { context: PanelProps["context"]; onBack: () => void }) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button variant="ghost" fit onClick={onBack}>
      {t("back")}
    </Button>
  );
}
