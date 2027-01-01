declare module "@xyflow/react" {
  type KeyCode = string | string[] | null;

  export interface ReactFlowProps<NodeType = unknown, EdgeType = unknown> {
    nodes?: NodeType[];
    edges?: EdgeType[];
    paneClickDistance?: number;
    nodeClickDistance?: number;
    selectionKeyCode?: KeyCode;
    panActivationKeyCode?: KeyCode;
    multiSelectionKeyCode?: KeyCode;
    zoomActivationKeyCode?: KeyCode;
    snapToGrid?: boolean;
    snapGrid?: [number, number];
    onlyRenderVisibleElements?: boolean;
    nodesDraggable?: boolean;
    nodesFocusable?: boolean;
    elementsSelectable?: boolean;
    selectNodesOnDrag?: boolean;
    panOnDrag?: boolean | number[];
    preventScrolling?: boolean;
    zoomOnScroll?: boolean;
    zoomOnPinch?: boolean;
    panOnScroll?: boolean;
    panOnScrollSpeed?: number;
    panOnScrollMode?: "free" | "vertical" | "horizontal";
    zoomOnDoubleClick?: boolean;
    nodeDragThreshold?: number;
    edgesFocusable?: boolean;
  }
}
