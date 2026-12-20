import { useEffect, useRef, type ReactElement } from "react";
import type { UiComponentContext, UiComponentNode } from "@madarch/contract-ui";

export function CardSlot({
  context,
  node,
}: {
  readonly context: UiComponentContext;
  readonly node: UiComponentNode;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    void context.renderComponent(node, context.signal).then((el) => {
      if (active && ref.current) ref.current.replaceChildren(el);
    });
    return () => {
      active = false;
    };
  }, [context, node]);
  return <div ref={ref} />;
}
