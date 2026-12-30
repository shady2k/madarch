import { useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import { cn } from "@madarch/contract-ui";
import type * as Ui from "@madarch/contract-ui";
import { t } from "./messages.ts";

type ZoomState = { readonly mode: "actual" | "fit"; readonly step: number };

const ZOOM = [
  [5, "[zoom:0.05]"],
  [10, "[zoom:0.1]"],
  [20, "[zoom:0.2]"],
  [32, "[zoom:0.32]"],
  [51, "[zoom:0.51]"],
  [64, "[zoom:0.64]"],
  [80, "[zoom:0.8]"],
  [100, "[zoom:1]"],
  [125, "[zoom:1.25]"],
  [156, "[zoom:1.56]"],
  [195, "[zoom:1.95]"],
  [244, "[zoom:2.44]"],
  [305, "[zoom:3.05]"],
  [381, "[zoom:3.81]"],
  [400, "[zoom:4]"],
] as const;
const NORMAL = 7;
const INITIAL: ZoomState = { mode: "fit", step: NORMAL };
const ACTUAL_NORMAL: ZoomState = { mode: "actual", step: NORMAL };

function ratioPct(rendered: number, natural: number): number | null {
  return rendered > 0 && natural > 0 ? (rendered / natural) * 100 : null;
}

function measureFitPercent(box: HTMLElement | null): number {
  const svg = box?.querySelector<SVGSVGElement>("svg");
  if (!svg) return 100;
  const rect = svg.getBoundingClientRect();
  const scaleW = ratioPct(rect.width, Number(svg.getAttribute("width")));
  if (scaleW === null) return 100;
  const scaleH = ratioPct(rect.height, Number(svg.getAttribute("height")));
  return scaleH === null ? scaleW : Math.min(scaleW, scaleH);
}

function neighborStep(percent: number, dir: -1 | 1): number {
  if (dir < 0) {
    for (let i = ZOOM.length - 1; i >= 0; i -= 1) if ((ZOOM[i]?.[0] ?? 0) < percent - 0.5) return i;
    return 0;
  }
  const idx = ZOOM.findIndex(([p]) => p > percent + 0.5);
  return idx >= 0 ? idx : ZOOM.length - 1;
}

function stepButtons(state: ZoomState, boxRef: RefObject<HTMLDivElement | null>) {
  const isActualNormal = state.mode === "actual" && state.step === NORMAL;
  const isFit = state.mode === "fit";
  const nextZoom = (dir: -1 | 1): ZoomState => ({
    mode: "actual",
    step: isFit
      ? neighborStep(measureFitPercent(boxRef.current), dir)
      : Math.max(0, Math.min(ZOOM.length - 1, state.step + dir)),
  });
  return [
    {
      label: t("zoom-out"),
      text: "−",
      resolve: () => nextZoom(-1),
      disabled: state.mode === "actual" && state.step === 0,
      pressed: undefined,
    },
    {
      label: t("zoom-in"),
      text: "+",
      resolve: () => nextZoom(1),
      disabled: state.mode === "actual" && state.step === ZOOM.length - 1,
      pressed: undefined,
    },
    {
      label: t("actual-size"),
      text: t("actual-size"),
      resolve: () => ACTUAL_NORMAL,
      disabled: false,
      pressed: isActualNormal,
    },
    {
      label: t("fit"),
      text: t("fit"),
      resolve: () => INITIAL,
      disabled: false,
      pressed: isFit,
    },
  ];
}

function ZoomToolbar({
  context,
  state,
  setState,
  boxRef,
}: {
  readonly context: Ui.UiComponentContext;
  readonly state: ZoomState;
  readonly setState: (state: ZoomState) => void;
  readonly boxRef: RefObject<HTMLDivElement | null>;
}): ReactElement {
  const Button = context.component<Ui.UiButtonProps>("ui.button");
  const [percent] = ZOOM[state.step] ?? ZOOM[NORMAL];
  const readout = state.mode === "fit" ? t("fit") : `${String(percent)}%`;
  return (
    <div className="dg-zoom-bar flex items-center gap-1">
      <output className="tabular-nums">{readout}</output>
      {stepButtons(state, boxRef).map(({ label, text, resolve, disabled, pressed }) => (
        <Button
          key={label}
          variant={pressed ? "outline" : "ghost"}
          size="sm"
          aria-label={label}
          {...(pressed !== undefined ? { "aria-pressed": pressed } : {})}
          disabled={disabled}
          onClick={() => {
            setState(resolve());
          }}
        >
          {text}
        </Button>
      ))}
    </div>
  );
}

function px(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Compute the max SVG height that keeps both the diagram and its non-SVG chrome inside `box`. */
export function computeFitMaxHeight(box: HTMLElement): number | null {
  const svg = box.querySelector<SVGSVGElement>("svg");
  if (!svg || box.querySelector("details[open]")) return null;
  const style = getComputedStyle(box);
  const maxH = px(style.maxHeight);
  const boxHeight = maxH > 0 ? maxH : box.clientHeight;
  if (!(boxHeight > 0)) return null;
  const border =
    maxH > 0 && style.boxSizing === "border-box" ? px(style.borderTopWidth) + px(style.borderBottomWidth) : 0;
  const chrome = Math.max(0, box.scrollHeight - svg.getBoundingClientRect().height);
  const available = Math.floor(boxHeight - border - chrome);
  return available > 0 ? available : null;
}

function observeFit(box: HTMLDivElement, update: () => void): () => void {
  const observer = typeof MutationObserver === "function" ? new MutationObserver(update) : undefined;
  observer?.observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(update) : undefined;
  resize?.observe(box);
  window.addEventListener("resize", update);
  return () => {
    observer?.disconnect();
    resize?.disconnect();
    window.removeEventListener("resize", update);
  };
}

function useFitMaxHeight(
  boxRef: RefObject<HTMLDivElement | null>,
  contentRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  source: string,
): void {
  useEffect(() => {
    const box = boxRef.current;
    const content = contentRef.current;
    if (!box || !content || !enabled) {
      content?.style.removeProperty("--diagram-fit-max-h");
      return;
    }
    const update = () => {
      const next = computeFitMaxHeight(box);
      const value = next !== null ? `${String(next)}px` : "";
      if (value && content.style.getPropertyValue("--diagram-fit-max-h") !== value) {
        content.style.setProperty("--diagram-fit-max-h", value);
      }
    };
    update();
    return observeFit(box, update);
  }, [boxRef, contentRef, enabled, source]);
}

function ZoomPane({
  context,
  format,
  source,
  onActivate,
}: Ui.UiDiagramFrameProps & { readonly context: Ui.UiComponentContext }): ReactElement {
  const ReadingContent = context.component<Ui.UiReadingContentProps>("ui.reading-content");
  const [state, setState] = useState<ZoomState>(INITIAL);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  useFitMaxHeight(boxRef, contentRef, state.mode === "fit", source);
  const [, zoomClass] = ZOOM[state.step] ?? ZOOM[NORMAL];
  const contentClass =
    state.mode === "fit"
      ? "w-full! [--diagram-svg-width:auto] [--diagram-svg-max-width:min(100%,var(--diagram-nat-w,100%))] [--diagram-svg-max-height:min(var(--diagram-fit-max-h,72vh),var(--diagram-nat-h,72vh))]"
      : cn(zoomClass, "w-max! min-w-full [--diagram-svg-max-width:none] [--diagram-svg-max-height:none]");
  return (
    <div className="min-w-0">
      <ZoomToolbar context={context} state={state} setState={setState} boxRef={boxRef} />
      <div ref={boxRef} className="dg-zoom-box max-h-[72vh] overflow-auto" data-diagram-mode={state.mode}>
        <div ref={contentRef} className={contentClass}>
          <ReadingContent format={format} source={source} onActivate={onActivate} />
        </div>
      </div>
    </div>
  );
}

export default function DiagramFrame({
  context,
  props,
}: Ui.UiReactComponentProps<Ui.UiDiagramFrameProps>): ReactElement | null {
  const Dialog = context.component("ui.dialog");
  const Button = context.component<Ui.UiButtonProps>("ui.button");
  if (!props) return null;
  return (
    <div className="diagram-frame min-w-0">
      <ZoomPane context={context} {...props} />
      <Dialog
        title={props.title}
        closeLabel={t("close")}
        trigger={
          <Button variant="outline" size="sm">
            {t("fullscreen")}
          </Button>
        }
      >
        <ZoomPane context={context} {...props} />
      </Dialog>
    </div>
  );
}
