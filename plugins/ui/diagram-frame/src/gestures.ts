import { UI_DIAGRAM_VIEWPORT_SELECTOR } from "@madarch/contract-ui";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Anchor {
  readonly graphic: Element;
  readonly fraction: Point;
  readonly target: Point;
}

const position = (event: MouseEvent): Point => ({ x: event.clientX, y: event.clientY });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const center = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function scroll(box: HTMLElement, dx: number, dy: number): boolean {
  const { scrollLeft, scrollTop } = box;
  box.scrollLeft += dx;
  box.scrollTop += dy;
  return scrollLeft !== box.scrollLeft || scrollTop !== box.scrollTop;
}

function nativeCanvas(event: Event): boolean {
  return event.composedPath().some((node) => node instanceof Element && node.matches(UI_DIAGRAM_VIEWPORT_SELECTOR));
}

function relativeTo(graphic: Element, point: Point): Point | undefined {
  const rect = graphic.getBoundingClientRect();
  if (!rect.width || !rect.height) return undefined;
  return { x: (point.x - rect.left) / rect.width, y: (point.y - rect.top) / rect.height };
}

function wheelUnit(event: WheelEvent, box: HTMLElement): number {
  if (event.deltaMode === 1) return 16;
  if (event.deltaMode === 2) return box.clientHeight;
  return 1;
}

type Zoom = (factor: number, from: Point, to: Point) => void;

function moveView(box: HTMLElement, zoom: Zoom, before: Point, after: Point, other?: Point) {
  if (!other) {
    scroll(box, before.x - after.x, before.y - after.y);
    return;
  }
  const span = distance(before, other);
  if (span > 0) zoom(distance(after, other) / span, center(before, other), center(after, other));
}

class PointerGesture {
  private readonly pointers = new Map<number, Point>();
  private origin: Point | undefined;
  private moved = false;

  constructor(
    private readonly box: HTMLDivElement,
    private readonly zoom: Zoom,
  ) {}

  down = (event: PointerEvent) => {
    if (nativeCanvas(event) || event.button !== 0 || this.pointers.size === 2) return;
    if (this.pointers.size && event.pointerType !== "touch") return;
    if (!this.pointers.size) {
      this.moved = false;
      this.origin = position(event);
    }
    this.pointers.set(event.pointerId, position(event));
    if (this.pointers.size === 2) this.moved = true;
  };

  private startMoving(event: PointerEvent, after: Point, previous: Point): Point | undefined {
    if (this.moved) return previous;
    const origin = this.origin ?? previous;
    if (distance(origin, after) < 5) return undefined;
    if (event.pointerType === "mouse" && event.isTrusted) this.box.setPointerCapture(event.pointerId);
    this.moved = true;
    return origin;
  }

  move = (event: PointerEvent) => {
    const previous = this.pointers.get(event.pointerId);
    if (!previous) return;
    const after = position(event);
    this.pointers.set(event.pointerId, after);
    const before = this.startMoving(event, after, previous);
    if (!before) return;

    this.box.dataset.dragging = "true";
    event.preventDefault();
    const other = [...this.pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
    moveView(this.box, this.zoom, before, after, other);
  };

  end = (event: PointerEvent) => {
    this.pointers.delete(event.pointerId);
    if (!this.pointers.size) delete this.box.dataset.dragging;
  };

  leave = (event: PointerEvent) => {
    if (!this.box.hasPointerCapture(event.pointerId)) this.end(event);
  };

  click = (event: MouseEvent) => {
    if (!this.moved || event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.moved = false;
  };
}

function listen(box: HTMLDivElement, zoom: Zoom): () => void {
  const pointers = new PointerGesture(box, zoom);
  const listeners = new AbortController();
  const { signal } = listeners;
  box.addEventListener(
    "wheel",
    (event) => {
      if (nativeCanvas(event)) return;
      const unit = wheelUnit(event, box);
      if (event.ctrlKey) {
        event.preventDefault();
        const point = position(event);
        zoom(Math.exp(-event.deltaY * unit * 0.01), point, point);
      } else if (scroll(box, event.deltaX * unit, event.deltaY * unit)) {
        event.preventDefault();
      }
    },
    { passive: false, signal },
  );
  box.addEventListener("pointerdown", pointers.down, { signal });
  box.addEventListener("pointermove", pointers.move, { signal });
  box.addEventListener("pointerup", pointers.end, { signal });
  box.addEventListener("pointercancel", pointers.end, { signal });
  box.addEventListener("lostpointercapture", pointers.end, { signal });
  box.addEventListener("pointerleave", pointers.leave, { signal });
  box.addEventListener("click", pointers.click, { capture: true, signal });
  return () => {
    listeners.abort();
  };
}

function restoreAnchor(box: HTMLElement, anchor: Anchor) {
  const bounds = anchor.graphic.getBoundingClientRect();
  scroll(
    box,
    bounds.left + bounds.width * anchor.fraction.x - anchor.target.x,
    bounds.top + bounds.height * anchor.fraction.y - anchor.target.y,
  );
}

export function useDiagramGestures(
  boxRef: RefObject<HTMLDivElement | null>,
  renderKey: string | null,
  percent: number | null,
  measureFit: (box: HTMLElement) => number,
  setPercent: (percent: number) => void,
): void {
  const anchor = useRef<Anchor | null>(null);
  const pending = useRef<number | null>(null);
  const current = useRef({ percent, setPercent });
  useLayoutEffect(() => {
    current.current = { percent, setPercent };
    const zoom = anchor.current;
    anchor.current = null;
    pending.current = null;
    if (boxRef.current && zoom) restoreAnchor(boxRef.current, zoom);
  });
  useEffect(() => {
    const box = boxRef.current;
    if (!box || renderKey === null) return;
    return listen(box, (factor, from, to) => {
      const graphic = box.querySelector("svg, iframe");
      if (!graphic) return;
      const previous = pending.current ?? current.current.percent ?? measureFit(box);
      const next = Math.min(400, Math.max(5, previous * factor));
      if (next === previous) {
        scroll(box, from.x - to.x, from.y - to.y);
        return;
      }
      const fraction = anchor.current?.fraction ?? relativeTo(graphic, from);
      if (!fraction) return;
      anchor.current = { graphic, fraction, target: to };
      pending.current = next;
      current.current.setPercent(next);
    });
  }, [boxRef, measureFit, renderKey]);
}
