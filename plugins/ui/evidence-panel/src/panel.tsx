import { useEffect, useRef, useState, type ReactElement } from "react";
import type { UiButtonProps, UiReactComponentProps, UiSheetProps } from "@madarch/contract-ui";
import type { Source, Statement } from "./data.ts";
import { SourceDetails, StatementDetails } from "./details.tsx";
import { t, type Bindings } from "./messages.ts";

export type Selection = { row: Statement; trigger: HTMLElement };
type Open = { source: Extract<Source, { restricted: false }>; trigger: HTMLElement };
type PanelProps = {
  context: UiReactComponentProps["context"];
  bindings?: Bindings | undefined;
  selected: Selection | null;
  close: () => void;
};
function useFocus(open: Open | undefined) {
  const restore = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open || !restore.current) return;
    restore.current.focus({ preventScroll: true });
    restore.current = null;
  }, [open]);
  return restore;
}
function PanelBody(p: PanelProps & { open?: Open | undefined; onBack: () => void; onOpen: (o: Open) => void }) {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <>
      {p.open && (
        <Button variant="ghost" fit onClick={p.onBack}>
          {t("back")}
        </Button>
      )}
      {p.open && <SourceDetails context={p.context} bindings={p.bindings} source={p.open.source} />}
      {p.selected && (
        <div hidden={Boolean(p.open)}>
          <StatementDetails
            key={p.selected.row.id}
            context={p.context}
            bindings={p.bindings}
            row={p.selected.row}
            onSource={p.onOpen}
          />
        </div>
      )}
    </>
  );
}
export function Panel(props: PanelProps): ReactElement {
  const [open, setOpen] = useState<Open>();
  const restore = useFocus(open);
  const Sheet = props.context.component<UiSheetProps>("ui.sheet");
  const trigger = useRef<HTMLElement | null>(null);
  if (props.selected) trigger.current = props.selected.trigger;
  const onBack = () => {
    if (open) restore.current = open.trigger;
    setOpen(undefined);
  };
  const onOpenChange = (next: boolean) => {
    if (!next) {
      restore.current = null;
      setOpen(undefined);
      props.close();
    }
  };
  const onCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    trigger.current?.focus({ preventScroll: true });
  };
  return (
    <Sheet
      open={Boolean(props.selected)}
      side="right"
      title={t("title")}
      className="evidence-panel"
      closeLabel={t("return-to-text")}
      showCloseLabel
      onCloseAutoFocus={onCloseAutoFocus}
      onOpenChange={onOpenChange}
    >
      <PanelBody {...props} open={open} onBack={onBack} onOpen={setOpen} />
    </Sheet>
  );
}
