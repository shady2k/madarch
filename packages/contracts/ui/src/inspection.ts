import type { ReactElement } from "react";

export interface UiInspection {
  readonly id: string;
  readonly path: string;
  readonly rect: Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">;
  readonly size: string;
  readonly padding: string;
  readonly gap: string;
  readonly props: string;
}

export interface UiInspectorProps {
  readonly buildSha?: string;
  readonly renderOutlines: (items: readonly UiInspection[]) => ReactElement;
  readonly read: () => UiInspection[];
  readonly watch: (refresh: () => void) => () => void;
}
