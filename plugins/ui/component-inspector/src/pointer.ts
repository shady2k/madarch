import { useEffect, useRef, useState, type RefObject } from "react";
import type { UiInspection, UiInspectorProps } from "@madarch/contract-ui";

type InspectorPick = UiInspectorProps["pick"];
type HoverValue = UiInspection | undefined;
type SetHover = (value: HoverValue | ((previous: HoverValue) => HoverValue)) => void;

function sameHover(previous: UiInspection | undefined, next: UiInspection | undefined): boolean {
  if (!previous || !next) return previous === next;
  return (
    previous.path === next.path &&
    previous.rect.left === next.rect.left &&
    previous.rect.top === next.rect.top &&
    previous.rect.width === next.rect.width &&
    previous.rect.height === next.rect.height
  );
}

function insideRoot(root: RefObject<HTMLDivElement | null>, target: EventTarget | null): boolean {
  if (!(target instanceof Node)) return false;
  const element = root.current;
  return element ? element.contains(target) : false;
}

function handleMove(
  event: PointerEvent,
  pick: InspectorPick,
  root: RefObject<HTMLDivElement | null>,
  setHover: SetHover,
) {
  if (event.pointerType === "touch" || insideRoot(root, event.target)) {
    setHover(undefined);
    return;
  }
  const next = pick(event.clientX, event.clientY);
  setHover((previous) => (sameHover(previous, next) ? previous : next));
}

function handleClick(
  event: MouseEvent,
  pick: InspectorPick,
  root: RefObject<HTMLDivElement | null>,
  setSelected: (path: string) => void,
) {
  if (insideRoot(root, event.target)) return;
  const hit = pick(event.clientX, event.clientY);
  if (!hit) return;
  event.preventDefault();
  event.stopPropagation();
  setSelected(hit.path);
}

function subscribePointer(
  pick: InspectorPick,
  root: RefObject<HTMLDivElement | null>,
  setHover: SetHover,
  setSelected: (path: string) => void,
): () => void {
  const clear = () => {
    setHover(undefined);
  };
  const onMove = (event: PointerEvent) => {
    handleMove(event, pick, root, setHover);
  };
  const onClick = (event: MouseEvent) => {
    handleClick(event, pick, root, setSelected);
  };
  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerleave", clear);
  document.addEventListener("scroll", clear, true);
  document.addEventListener("click", onClick, true);
  window.addEventListener("blur", clear);
  window.addEventListener("resize", clear);
  return () => {
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerleave", clear);
    document.removeEventListener("scroll", clear, true);
    document.removeEventListener("click", onClick, true);
    window.removeEventListener("blur", clear);
    window.removeEventListener("resize", clear);
  };
}

export function usePointerSelection(pick: InspectorPick) {
  const [selected, setSelected] = useState("");
  const [hover, setHover] = useState<HoverValue>();
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => subscribePointer(pick, rootRef, setHover, setSelected), [pick]);
  return { selected, setSelected, hover, rootRef };
}
