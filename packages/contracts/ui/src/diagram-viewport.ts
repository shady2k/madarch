/** Commands for diagram renderers that manage their own viewport. Zoom uses percentages. */
export type UiDiagramViewportCommand =
  | { readonly type: "read"; readonly report: (percent: number) => void }
  | { readonly type: "fit" }
  | { readonly type: "zoom"; readonly percent: number };

export const UI_DIAGRAM_VIEWPORT_EVENT = "madarch:diagram-viewport";
export const UI_DIAGRAM_VIEWPORT_SELECTOR = "[data-native-diagram-viewport]";
