import { useEffect, useState, type ReactElement } from "react";
import { searchCommands, type UiInspectorProps, type UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { Panel } from "./panel.tsx";

type Props = UiReactComponentProps<UiInspectorProps>;

function useInspector() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const unregister = searchCommands.register({
      id: "ui.component-inspector",
      label: () => t("title"),
      run: () => {
        setOpen(true);
      },
    });
    const keydown = (event: KeyboardEvent) => {
      if (
        event.altKey &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.code === "KeyI" &&
        !event.repeat
      ) {
        event.preventDefault();
        setOpen((value) => !value);
      } else if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", keydown);
    return () => {
      unregister();
      window.removeEventListener("keydown", keydown);
    };
  }, []);
  return {
    open,
    close: () => {
      setOpen(false);
    },
  };
}

export default function ComponentInspector(args: Props): ReactElement | null {
  const { open, close } = useInspector();
  return open && args.props ? <Panel context={args.context} props={args.props} close={close} /> : null;
}
