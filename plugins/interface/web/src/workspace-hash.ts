import { useCallback, useMemo, useRef } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";

export function useShellScroll() {
  const target = useRef<UiComponentContext["scroll"]>(undefined);
  const onScrollContainer = useCallback((ctrl: UiComponentContext["scroll"]) => {
    target.current = ctrl;
  }, []);
  const scroll = useMemo<NonNullable<UiComponentContext["scroll"]>>(
    () => ({
      top: () => target.current?.top() ?? 0,
      to: (top: number) => {
        target.current?.to(top);
      },
    }),
    [],
  );
  return { scroll, onScrollContainer };
}
