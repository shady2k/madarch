import { useDiagramGestures } from "./gestures.ts";
import { useEffect, useRef, useState, type ReactElement, type RefObject } from "react";
import {
  cn,
  dismissToast,
  showToast,
  UI_DIAGRAM_VIEWPORT_EVENT,
  UI_DIAGRAM_VIEWPORT_SELECTOR,
} from "@madarch/contract-ui";
import type * as Ui from "@madarch/contract-ui";
import {
  DiagramCodePane,
  DiagramErrorPane,
  DiagramExportButton,
  downloadDiagramSvg,
  resolveActiveEngine,
  resolveEngines,
  SegmentedSwitch,
  writeClipboardText,
  type DiagramEngineOption,
  type DiagramMode,
} from "./controls.tsx";
import { DiagramRelationGroups } from "./relation-group.tsx";
import { t } from "./messages.ts";

type ZoomState = { readonly mode: "actual"; readonly percent: number } | { readonly mode: "fit" };

const ZOOM = [5, 10, 20, 32, 51, 64, 80, 100, 125, 156, 195, 244, 305, 381, 400];
const MIN = 5;
const MAX = 400;
const INITIAL: ZoomState = { mode: "fit" };
const ACTUAL_NORMAL: ZoomState = { mode: "actual", percent: 100 };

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
  return dir < 0
    ? ([...ZOOM].reverse().find((p) => p < percent - 0.5) ?? MIN)
    : (ZOOM.find((p) => p > percent + 0.5) ?? MAX);
}

function nativeViewportCommand(box: HTMLElement | null, detail: Ui.UiDiagramViewportCommand): void {
  box
    ?.querySelector(UI_DIAGRAM_VIEWPORT_SELECTOR)
    ?.dispatchEvent(new CustomEvent(UI_DIAGRAM_VIEWPORT_EVENT, { detail }));
}

function readPercent(box: HTMLElement | null, state: ZoomState): number {
  let percent = state.mode === "fit" ? measureFitPercent(box) : state.percent;
  nativeViewportCommand(box, {
    type: "read",
    report: (native) => {
      percent = native;
    },
  });
  return percent;
}

function applyZoom(box: HTMLElement | null, state: ZoomState, setState: (state: ZoomState) => void): void {
  nativeViewportCommand(box, state.mode === "fit" ? { type: "fit" } : { type: "zoom", percent: state.percent });
  setState(state);
}

function stepButtons(state: ZoomState, boxRef: RefObject<HTMLDivElement | null>) {
  const isActualNormal = state.mode === "actual" && state.percent === 100;
  const nextZoom = (dir: -1 | 1): ZoomState => ({
    mode: "actual",
    percent: neighborStep(readPercent(boxRef.current, state), dir),
  });
  return [
    {
      label: t("zoom-out"),
      text: "−",
      resolve: () => nextZoom(-1),
      disabled: state.mode === "actual" && state.percent === MIN,
      pressed: undefined,
    },
    {
      label: t("zoom-in"),
      text: "+",
      resolve: () => nextZoom(1),
      disabled: state.mode === "actual" && state.percent === MAX,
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
      pressed: state.mode === "fit",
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
  return (
    <div className="dg-zoom-bar !m-0 flex shrink-0 items-center gap-1">
      {state.mode === "actual" ? (
        <output className="tabular-nums">{`${String(Math.round(state.percent))}%`}</output>
      ) : null}
      {stepButtons(state, boxRef).map(({ label, text, resolve, disabled, pressed }) => (
        <Button
          key={label}
          variant={pressed ? "outline" : "ghost"}
          size="sm"
          aria-label={label}
          {...(pressed !== undefined ? { "aria-pressed": pressed } : {})}
          disabled={disabled}
          onClick={() => {
            applyZoom(boxRef.current, resolve(), setState);
          }}
        >
          {text}
        </Button>
      ))}
    </div>
  );
}

const INITIAL_VIEW_MARGIN = 16;
const DIAGRAM_NODE_SELECTOR = ".node, .er.entityBox";

function clampScroll(value: number, max: number): number {
  return Math.max(0, Math.min(max, value));
}

function pickInitialNode(box: HTMLElement): Element | null {
  let best: Element | null = null;
  let bestLeft = Number.POSITIVE_INFINITY;
  let bestTop = Number.POSITIVE_INFINITY;
  for (const el of box.querySelectorAll(DIAGRAM_NODE_SELECTOR)) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (rect.left < bestLeft - 1 || (Math.abs(rect.left - bestLeft) <= 1 && rect.top < bestTop)) {
      best = el;
      bestLeft = rect.left;
      bestTop = rect.top;
    }
  }
  return best;
}

function alignHorizontal(box: HTMLElement, rect: DOMRect, view: DOMRect): void {
  const maxLeft = Math.max(0, box.scrollWidth - box.clientWidth);
  if (maxLeft <= 0) return;
  if (rect.left >= view.left + INITIAL_VIEW_MARGIN && rect.right <= view.right - INITIAL_VIEW_MARGIN) return;
  const nodeLeft = rect.left - view.left + box.scrollLeft;
  box.scrollLeft = clampScroll(nodeLeft - INITIAL_VIEW_MARGIN, maxLeft);
}

function alignVertical(box: HTMLElement, rect: DOMRect, view: DOMRect): void {
  const maxTop = Math.max(0, box.scrollHeight - box.clientHeight);
  if (maxTop <= 0) return;
  const nodeTop = rect.top - view.top + box.scrollTop;
  box.scrollTop = clampScroll(nodeTop + rect.height / 2 - box.clientHeight / 2, maxTop);
}

function scrollInitialNodeIntoView(box: HTMLElement | null): boolean {
  if (!box || !box.querySelector("svg") || box.clientWidth <= 0 || box.clientHeight <= 0) return false;
  const node = pickInitialNode(box);
  if (!node) return false;
  const view = box.getBoundingClientRect();
  const rect = node.getBoundingClientRect();
  alignHorizontal(box, rect, view);
  alignVertical(box, rect, view);
  return true;
}

function useInitialActualScroll(
  boxRef: RefObject<HTMLDivElement | null>,
  key: string,
  defaultZoom: Ui.UiDiagramFrameProps["defaultZoom"],
  mode: DiagramMode,
  activeError: string | undefined,
): void {
  const enabled = defaultZoom === "actual" && mode === "diagram" && activeError === undefined;
  const appliedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || appliedRef.current === key) return undefined;
    if (!boxRef.current) return undefined;
    let observer: MutationObserver | undefined;
    let raf = 0;
    const apply = () => {
      if (appliedRef.current === key) return;
      if (!scrollInitialNodeIntoView(boxRef.current)) return;
      appliedRef.current = key;
      observer?.disconnect();
    };
    apply();
    if (appliedRef.current === key) return undefined;
    if (typeof requestAnimationFrame === "function") {
      raf = requestAnimationFrame(apply);
    }
    if (typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(apply);
      observer.observe(boxRef.current, { childList: true, subtree: true });
    }
    return () => {
      if (raf) cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [boxRef, key, enabled]);
}

function useRenderError(
  boxRef: RefObject<HTMLDivElement | null>,
  key: string,
  enabled: boolean,
  onError: (detail: string | undefined) => void,
): void {
  const callbackRef = useRef(onError);
  useEffect(() => {
    callbackRef.current = onError;
  }, [onError]);
  useEffect(() => {
    if (!enabled || !boxRef.current) return undefined;
    const inspect = () => {
      const marker = boxRef.current?.querySelector("[data-diagram-error='1']");
      if (!marker) return;
      const detail = marker.getAttribute("data-diagram-error-detail") ?? "";
      callbackRef.current(detail || undefined);
    };
    inspect();
    if (typeof MutationObserver === "undefined") return undefined;
    const observer = new MutationObserver(inspect);
    observer.observe(boxRef.current, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  }, [boxRef, key, enabled]);
}

function EngineSegmentedSwitch(p: {
  readonly context: Ui.UiComponentContext;
  readonly engines: readonly DiagramEngineOption[];
  readonly activeEngine: DiagramEngineOption;
  readonly onEngineSelect: (id: string) => void;
}): ReactElement {
  const options = p.engines.map(({ id, label, disabled }) => ({
    value: id,
    label,
    ...(disabled === undefined ? {} : { disabled }),
  }));
  return (
    <SegmentedSwitch
      context={p.context}
      label={t("engine-label")}
      value={p.activeEngine.id}
      options={options}
      onChange={p.onEngineSelect}
      testId="diagram-engine-switch"
    />
  );
}

function EngineSwitch(p: {
  readonly context: Ui.UiComponentContext;
  readonly engines: readonly DiagramEngineOption[];
  readonly activeEngine: DiagramEngineOption;
  readonly onEngineSelect: (id: string) => void;
}): ReactElement | null {
  if (p.engines.length <= 1) return null;
  const segmented = <EngineSegmentedSwitch {...p} />;
  if (p.context.hasReactComponent?.("ui.choice-menu") !== true) return segmented;
  const ChoiceMenu = p.context.component<Ui.UiChoiceMenuProps>("ui.choice-menu");
  const menuOptions = p.engines.map(({ id, label }) => ({ value: id, label }));
  return (
    <>
      <div className="dg-switch-compact shrink-0">
        <ChoiceMenu
          label={t("engine-label")}
          value={p.activeEngine.id}
          options={menuOptions}
          onChange={p.onEngineSelect}
          className="h-7 gap-1 px-1.5"
          testId="diagram-engine-menu"
        />
      </div>
      <div className="dg-switch-wide items-center gap-2">{segmented}</div>
    </>
  );
}

const MODE_SWITCH_CLASS = "dg-switch-wide shrink-0 [&_.dg-seg-options]:flex-nowrap [&_.dg-seg-options>button]:px-2.5";

function ModeSwitch(p: {
  readonly context: Ui.UiComponentContext;
  readonly mode: DiagramMode;
  readonly onModeSelect: (next: DiagramMode) => void;
}): ReactElement {
  const options = [
    { value: "diagram", label: t("mode-diagram") },
    { value: "code", label: t("mode-code") },
  ];
  const onChange = (next: string) => {
    p.onModeSelect(next === "code" ? "code" : "diagram");
  };
  const segmented = (
    <SegmentedSwitch
      context={p.context}
      label={t("mode-label")}
      value={p.mode}
      options={options}
      onChange={onChange}
      testId="diagram-mode-switch"
    />
  );
  if (p.context.hasReactComponent?.("ui.choice-menu") !== true) return segmented;
  const ChoiceMenu = p.context.component<Ui.UiChoiceMenuProps>("ui.choice-menu");
  return (
    <>
      <div className="dg-switch-compact">
        <ChoiceMenu
          label={t("mode-label")}
          value={p.mode}
          options={options}
          onChange={onChange}
          className="h-7 gap-1 px-1.5"
          testId="diagram-mode-menu"
        />
      </div>
      <div className={MODE_SWITCH_CLASS}>{segmented}</div>
    </>
  );
}

function EngineAndModeSwitches(p: {
  readonly context: Ui.UiComponentContext;
  readonly engines: readonly DiagramEngineOption[];
  readonly activeEngine: DiagramEngineOption;
  readonly mode: DiagramMode;
  readonly onEngineSelect: (id: string) => void;
  readonly onModeSelect: (next: DiagramMode) => void;
}): ReactElement {
  const hasDropdownMenu = p.context.hasReactComponent?.("ui.dropdown-menu") === true;
  if (p.engines.length > 1 && hasDropdownMenu) {
    return (
      <EngineSwitch
        context={p.context}
        engines={p.engines}
        activeEngine={p.activeEngine}
        onEngineSelect={p.onEngineSelect}
      />
    );
  }
  return (
    <>
      <EngineSwitch
        context={p.context}
        engines={p.engines}
        activeEngine={p.activeEngine}
        onEngineSelect={p.onEngineSelect}
      />
      <ModeSwitch context={p.context} mode={p.mode} onModeSelect={p.onModeSelect} />
    </>
  );
}

interface FrameHeaderProps {
  readonly context: Ui.UiComponentContext;
  readonly props: Ui.UiDiagramFrameProps;
  readonly state: FrameState;
  readonly boxRef: RefObject<HTMLDivElement | null>;
  readonly showZoom: boolean;
  readonly allowFullscreen: boolean;
  readonly fullscreen: boolean;
}

function moreMenuItems(nextMode: DiagramMode, showZoom: boolean, canExportSvg: boolean): Ui.UiDropdownMenuItem[] {
  return [
    { id: "mode", label: nextMode === "code" ? t("mode-code") : t("mode-diagram"), icon: "code" },
    ...(showZoom
      ? [
          { id: "zoom-in", label: t("zoom-in"), icon: "plus" },
          { id: "zoom-out", label: t("zoom-out"), icon: "minus" },
          { id: "actual", label: t("actual-size"), icon: "maximize" },
        ]
      : []),
    ...(canExportSvg ? [{ id: "svg", label: t("export-svg"), icon: "file-text" }] : []),
    { id: "copy", label: t("copy-source"), icon: "copy" },
  ];
}

function handleMoreAction(
  id: string,
  nextMode: DiagramMode,
  props: Ui.UiDiagramFrameProps,
  state: FrameState,
  boxRef: RefObject<HTMLDivElement | null>,
): void {
  const step = (dir: -1 | 1): ZoomState => ({
    mode: "actual",
    percent: neighborStep(readPercent(boxRef.current, state.zoomState), dir),
  });
  const actions: Record<string, () => void> = {
    mode: () => {
      state.onModeSelect(nextMode);
    },
    "zoom-in": () => {
      applyZoom(boxRef.current, step(1), state.setZoomState);
    },
    "zoom-out": () => {
      applyZoom(boxRef.current, step(-1), state.setZoomState);
    },
    actual: () => {
      applyZoom(boxRef.current, ACTUAL_NORMAL, state.setZoomState);
    },
    svg: () => {
      downloadDiagramSvg(boxRef.current?.querySelector<SVGSVGElement>("svg") ?? null, props.title);
    },
    copy: () => {
      void writeClipboardText(state.activeEngine.source);
    },
  };
  actions[id]?.();
}

function moreMenuTrigger(context: Ui.UiComponentContext): ReactElement {
  const Button = context.component<Ui.UiButtonProps>("ui.button");
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      icon="more-horizontal"
      aria-label={t("more")}
      data-testid="diagram-more-trigger"
    />
  );
}

function DiagramMoreMenu({
  context,
  props,
  state,
  boxRef,
  showZoom,
}: Pick<FrameHeaderProps, "context" | "props" | "state" | "boxRef" | "showZoom">): ReactElement {
  const canExportSvg = state.mode !== "code" && state.activeError === undefined;
  const nextMode: DiagramMode = state.mode === "code" ? "diagram" : "code";
  if (!context.hasReactComponent?.("ui.dropdown-menu")) {
    const onExportSvg = () => {
      downloadDiagramSvg(boxRef.current?.querySelector<SVGSVGElement>("svg") ?? null, props.title);
    };
    return (
      <DiagramExportButton
        context={context}
        title={props.title}
        source={state.activeEngine.source}
        canExportSvg={canExportSvg}
        onExportSvg={onExportSvg}
      />
    );
  }
  const DropdownMenu = context.component<Ui.UiDropdownMenuProps>("ui.dropdown-menu");
  return (
    <DropdownMenu
      label={t("more")}
      items={moreMenuItems(nextMode, showZoom, canExportSvg)}
      testId="diagram-more-menu"
      align="end"
      onSelect={(id) => {
        handleMoreAction(id, nextMode, props, state, boxRef);
      }}
      trigger={moreMenuTrigger(context)}
    />
  );
}

function FrameActions({
  context,
  props,
  state,
  boxRef,
  showZoom,
  allowFullscreen,
  fullscreen,
}: FrameHeaderProps): ReactElement {
  const Button = context.component<Ui.UiButtonProps>("ui.button");
  const hasDropdownMenu = context.hasReactComponent?.("ui.dropdown-menu") === true;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1 sm:gap-1.5">
      {showZoom ? (
        fullscreen || !hasDropdownMenu ? (
          <ZoomToolbar context={context} state={state.zoomState} setState={state.setZoomState} boxRef={boxRef} />
        ) : (
          <Button
            variant="ghost"
            size="sm"
            aria-label={t("fit")}
            aria-pressed={state.zoomState.mode === "fit"}
            data-testid="diagram-fit-button"
            onClick={() => {
              applyZoom(boxRef.current, INITIAL, state.setZoomState);
            }}
          >
            {t("fit")}
          </Button>
        )
      ) : null}
      {allowFullscreen ? <FullscreenTrigger context={context} props={props} state={state} /> : null}
      <DiagramMoreMenu context={context} props={props} state={state} boxRef={boxRef} showZoom={showZoom} />
    </div>
  );
}

function FrameHeader({ boxRef, ...p }: FrameHeaderProps): ReactElement {
  return (
    <div
      className="min-w-0 shrink-0 border-b border-line bg-[var(--surface-subtle)]"
      data-testid="diagram-frame-header"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-2 py-1.5 sm:px-3 sm:py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
          {!p.props.hideTitle ? (
            <span className="hidden min-w-0 max-w-full truncate text-small font-medium text-ink sm:inline">
              {p.props.title}
            </span>
          ) : null}
          <div className="inline-flex shrink-0 items-center gap-1.5 sm:gap-2">
            <EngineAndModeSwitches
              context={p.context}
              engines={p.state.engines}
              activeEngine={p.state.activeEngine}
              mode={p.state.mode}
              onEngineSelect={p.state.onEngineSelect}
              onModeSelect={p.state.onModeSelect}
            />
          </div>
        </div>
        <FrameActions {...p} boxRef={boxRef} />
      </div>
    </div>
  );
}

// Keep fit-mode arbitrary classes as static literals so Tailwind v4 emits them.
const FIT_CLASS =
  "w-full! [--diagram-svg-width:auto] [--diagram-svg-max-width:min(100%,var(--diagram-nat-w,100%))] [--diagram-svg-max-height:min(var(--diagram-fit-max-h,72vh),var(--diagram-nat-h,72vh))]";
const FIT_FULLSCREEN_CLASS =
  "w-full! [--diagram-svg-width:auto] [--diagram-svg-max-width:min(100%,var(--diagram-nat-w,100%))] [--diagram-svg-max-height:min(var(--diagram-fit-max-h,var(--diagram-canvas-height)),var(--diagram-nat-h,var(--diagram-canvas-height)))]";

function px(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function canvasContentHeight(box: HTMLElement, style: CSSStyleDeclaration): number {
  const content = box.firstElementChild;
  if (!content) return box.scrollHeight;
  return (
    content.getBoundingClientRect().bottom - box.getBoundingClientRect().top + box.scrollTop + px(style.paddingBottom)
  );
}

/** Compute the max SVG height that keeps both the diagram and its non-SVG chrome inside `box`. */
export function computeFitMaxHeight(box: HTMLElement): number | null {
  const svg = box.querySelector<SVGSVGElement>("svg");
  if (!svg || box.querySelector("details[open]")) return null;
  const style = getComputedStyle(box);
  const maxH = px(style.maxHeight);
  const boxHeight = maxH > 0 ? maxH : box.clientHeight;
  const border =
    maxH > 0 && style.boxSizing === "border-box" ? px(style.borderTopWidth) + px(style.borderBottomWidth) : 0;
  const contentHeight = maxH > 0 ? box.scrollHeight : canvasContentHeight(box, style);
  const chrome = Math.max(0, contentHeight - svg.getBoundingClientRect().height);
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

function useFitMaxHeight(boxRef: RefObject<HTMLDivElement | null>, enabled: boolean, renderKey: string): void {
  useEffect(() => {
    const box = boxRef.current;
    const content = box?.firstElementChild as HTMLElement | null | undefined;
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
  }, [boxRef, enabled, renderKey]);
}

function zoomContentClass(state: ZoomState, fullscreen = false): string {
  if (state.mode === "fit") return fullscreen ? FIT_FULLSCREEN_CLASS : FIT_CLASS;
  return "[--diagram-svg-max-width:none] [--diagram-svg-max-height:none]";
}

interface ViewportProps {
  readonly context: Ui.UiComponentContext;
  readonly title: string;
  readonly activeEngine: DiagramEngineOption;
  readonly fallbackEngine?: DiagramEngineOption;
  readonly mode: DiagramMode;
  readonly activeError?: string;
  readonly renderKey: string;
  readonly zoomState: ZoomState;
  readonly boxRef: RefObject<HTMLDivElement | null>;
  readonly fullscreen?: boolean;
  readonly onActivate?: Ui.UiRenderOptions["onActivate"];
  readonly onRetry: () => void;
  readonly onOpenCode: () => void;
  readonly onSwitchEngine: (id: string) => void;
}

function FrameDiagramViewport(p: ViewportProps): ReactElement {
  const relationGroups = p.activeEngine.relationGroups ?? [];
  const hasGroups = relationGroups.length > 0;
  if (hasGroups && p.activeEngine.replaceViewport) return <DiagramRelationGroups groups={relationGroups} />;
  const ReadingContent = p.context.component<Ui.UiReadingContentProps>("ui.reading-content");
  const displaySource = hasGroups ? (p.activeEngine.viewportSource ?? p.activeEngine.source) : p.activeEngine.source;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div
        className={cn("dg-zoom-content", zoomContentClass(p.zoomState, p.fullscreen))}
        style={p.zoomState.mode === "actual" ? { zoom: p.zoomState.percent / 100 } : undefined}
      >
        <ReadingContent format={p.activeEngine.format} source={displaySource} onActivate={p.onActivate} />
      </div>
      {hasGroups ? <DiagramRelationGroups groups={relationGroups} /> : null}
    </div>
  );
}

function FrameViewport(p: ViewportProps): ReactElement {
  if (p.mode === "code") {
    return (
      <DiagramCodePane
        context={p.context}
        title={p.title}
        language={p.activeEngine.format}
        source={p.activeEngine.source}
      />
    );
  }
  if (p.activeError !== undefined) {
    return (
      <DiagramErrorPane
        context={p.context}
        message={p.activeError}
        {...(p.fallbackEngine ? { fallbackEngine: p.fallbackEngine, onSwitchEngine: p.onSwitchEngine } : {})}
        onRetry={p.onRetry}
        onOpenCode={p.onOpenCode}
      />
    );
  }
  return <FrameDiagramViewport {...p} />;
}

function sourceFingerprint(source: string): string {
  let hash = 2166136261;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${String(source.length)}:${(hash >>> 0).toString(36)}`;
}

function renderFullscreenButton(context: Ui.UiComponentContext): ReactElement {
  const Button = context.component<Ui.UiButtonProps>("ui.button");
  const Icon = context.hasReactComponent?.("ui.icon") ? context.component<Ui.UiIconProps>("ui.icon") : undefined;
  return (
    <Button
      variant="ghost"
      size={Icon ? "icon-sm" : "sm"}
      aria-label={t("fullscreen")}
      title={t("fullscreen")}
      data-testid="diagram-fullscreen-trigger"
    >
      {Icon ? <Icon name="maximize-2" size={14} /> : t("fullscreen-short")}
    </Button>
  );
}

function FullscreenTrigger({
  context,
  props,
  state,
}: {
  readonly context: Ui.UiComponentContext;
  readonly props: Ui.UiDiagramFrameProps;
  readonly state: FrameState;
}): ReactElement {
  const Dialog = context.component<Ui.UiDialogProps>("ui.dialog");
  const fullscreenProps: Ui.UiDiagramFrameProps = {
    ...props,
    activeEngine: state.activeEngine.id,
    hideTitle: true,
    mode: state.mode,
    onEngineChange: state.onEngineSelect,
    onModeChange: state.onModeSelect,
    onRetry: state.onRetry,
  };
  return (
    <Dialog title={props.title} closeLabel={t("close")} size="fullscreen" trigger={renderFullscreenButton(context)}>
      <FrameBody context={context} props={fullscreenProps} allowFullscreen={false} fullscreen />
    </Dialog>
  );
}

function useFrameHandlers(
  props: Ui.UiDiagramFrameProps,
  setSelectedEngine: (id: string) => void,
  setLocalMode: (next: DiagramMode) => void,
  setRenderError: (value: string | null) => void,
  setAttempt: (fn: (prev: number) => number) => void,
) {
  return {
    onEngineSelect: (id: string) => {
      setSelectedEngine(id);
      setRenderError(null);
      props.onEngineChange?.(id);
    },
    onModeSelect: (next: DiagramMode) => {
      setLocalMode(next);
      props.onModeChange?.(next);
    },
    onRetry: () => {
      setRenderError(null);
      setAttempt((prev) => prev + 1);
      props.onRetry?.();
    },
  };
}

function useFrameState(props: Ui.UiDiagramFrameProps) {
  const engines = resolveEngines(props);
  const fallback = { id: props.format, label: props.format, format: props.format, source: props.source };
  const [selectedEngine, setSelectedEngine] = useState<string | undefined>(props.activeEngine ?? props.defaultEngine);
  const [localMode, setLocalMode] = useState<DiagramMode>(props.defaultMode ?? "diagram");
  const [renderError, setRenderError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [zoomState, setZoomState] = useState<ZoomState>(props.defaultZoom === "actual" ? ACTUAL_NORMAL : INITIAL);
  const activeEngine = resolveActiveEngine(engines, props.activeEngine ?? selectedEngine, fallback);
  const mode = props.mode ?? localMode;
  const activeError = props.error ?? (renderError === null ? undefined : renderError);
  const renderKey = `${activeEngine.id}:${activeEngine.format}:${String(attempt)}:${sourceFingerprint(activeEngine.source)}`;
  const handlers = useFrameHandlers(props, setSelectedEngine, setLocalMode, setRenderError, setAttempt);
  return { engines, activeEngine, mode, activeError, renderKey, zoomState, setZoomState, setRenderError, ...handlers };
}

type FrameState = ReturnType<typeof useFrameState>;

function buildViewportProps(
  context: Ui.UiComponentContext,
  props: Ui.UiDiagramFrameProps,
  s: ReturnType<typeof useFrameState>,
): Omit<ViewportProps, "boxRef"> {
  const altEngine = s.engines.find((item) => item.id !== s.activeEngine.id && item.disabled !== true);
  return {
    context,
    title: props.title,
    activeEngine: s.activeEngine,
    mode: s.mode,
    renderKey: s.renderKey,
    zoomState: s.zoomState,
    onRetry: s.onRetry,
    onOpenCode: () => {
      s.onModeSelect("code");
    },
    onSwitchEngine: s.onEngineSelect,
    ...(altEngine ? { fallbackEngine: altEngine } : {}),
    ...(s.activeError !== undefined ? { activeError: s.activeError } : {}),
    ...(props.onActivate ? { onActivate: props.onActivate } : {}),
  };
}

function useErrorToast(
  context: Ui.UiComponentContext,
  activeError: string | undefined,
  mode: DiagramMode,
  renderKey: string,
): void {
  const lastToastRef = useRef<string | undefined>(undefined);
  const toastIdRef = useRef<string | undefined>(undefined);
  const hasToast = context.hasReactComponent?.("ui.toast") === true;
  useEffect(() => {
    if (!hasToast || mode === "code" || activeError === undefined) {
      lastToastRef.current = undefined;
      if (toastIdRef.current !== undefined) {
        dismissToast(toastIdRef.current);
        toastIdRef.current = undefined;
      }
      return;
    }
    const toastKey = `${renderKey}:${activeError}`;
    if (lastToastRef.current === toastKey) return;
    lastToastRef.current = toastKey;
    const toastId = `diagram-frame-error:${toastKey}`;
    toastIdRef.current = toastId;
    showToast({ id: toastId, variant: "alert", message: t("error-toast"), placement: "top-end" });
  }, [hasToast, mode, activeError, renderKey]);
  useEffect(
    () => () => {
      if (toastIdRef.current !== undefined) {
        dismissToast(toastIdRef.current);
        toastIdRef.current = undefined;
      }
    },
    [],
  );
}

function EngineNotice({
  context,
  notice,
}: {
  readonly context: Ui.UiComponentContext;
  readonly notice: string;
}): ReactElement {
  const Alert = context.component<Ui.UiAlertProps>("ui.alert");
  return (
    <div className="border-b border-line px-3 py-2" data-testid="diagram-engine-notice">
      <Alert variant="warning">{notice}</Alert>
    </div>
  );
}

function isRelationOnlyViewport(engine: DiagramEngineOption): boolean {
  return engine.replaceViewport === true && (engine.relationGroups?.length ?? 0) > 0;
}

function FrameViewportContainer(p: {
  readonly boxRef: RefObject<HTMLDivElement | null>;
  readonly renderKey: string;
  readonly boxClass: string;
  readonly replaceViewport: boolean;
  readonly zoomMode: ZoomState["mode"];
  readonly viewport: ReactElement;
}): ReactElement {
  return (
    <div
      key={p.renderKey}
      ref={p.boxRef}
      className={cn(p.boxClass, p.replaceViewport && "type-fan-viewport")}
      data-diagram-mode={p.zoomMode}
    >
      {p.viewport}
    </div>
  );
}

function FrameViewportSlot(p: {
  readonly boxRef: RefObject<HTMLDivElement | null>;
  readonly renderKey: string;
  readonly fullscreen: boolean;
  readonly framed: boolean;
  readonly replaceViewport: boolean;
  readonly zoomMode: ZoomState["mode"];
  readonly viewport: ReactElement;
}): ReactElement {
  if (!p.framed) {
    return p.fullscreen ? <div className="min-h-0 flex-1 overflow-auto">{p.viewport}</div> : p.viewport;
  }
  const boxClass = cn("dg-zoom-box overflow-auto p-3", p.fullscreen && "dg-zoom-box-fullscreen");
  return (
    <FrameViewportContainer
      boxRef={p.boxRef}
      renderKey={p.renderKey}
      boxClass={boxClass}
      replaceViewport={p.replaceViewport}
      zoomMode={p.zoomMode}
      viewport={p.viewport}
    />
  );
}

function useViewportEffects(
  boxRef: RefObject<HTMLDivElement | null>,
  context: Ui.UiComponentContext,
  props: Ui.UiDiagramFrameProps,
  s: FrameState,
  showZoom: boolean,
): void {
  useRenderError(boxRef, s.renderKey, showZoom, (detail) => {
    s.setRenderError(detail ?? "");
  });
  useInitialActualScroll(boxRef, s.renderKey, props.defaultZoom, s.mode, s.activeError);
  useFitMaxHeight(boxRef, showZoom && s.zoomState.mode === "fit", s.renderKey);
  useDiagramGestures(
    boxRef,
    showZoom ? s.renderKey : null,
    s.zoomState.mode === "actual" ? s.zoomState.percent : null,
    measureFitPercent,
    (percent) => {
      s.setZoomState({ mode: "actual", percent });
    },
  );
  useErrorToast(context, s.activeError, s.mode, s.renderKey);
}

function FrameBody(p: {
  readonly context: Ui.UiComponentContext;
  readonly props: Ui.UiDiagramFrameProps;
  readonly allowFullscreen: boolean;
  readonly fullscreen?: boolean;
}): ReactElement {
  const { context, props, allowFullscreen, fullscreen = false } = p;
  const boxRef = useRef<HTMLDivElement | null>(null);
  const s = useFrameState(props);
  const replaceViewport = isRelationOnlyViewport(s.activeEngine);
  const showZoom = s.mode !== "code" && s.activeError === undefined && !replaceViewport;
  useViewportEffects(boxRef, context, props, s, showZoom);
  const viewport = <FrameViewport {...buildViewportProps(context, props, s)} boxRef={boxRef} fullscreen={fullscreen} />;
  return (
    <div
      className={cn(
        "dg-frame-container min-w-0 overflow-hidden rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)]",
        fullscreen && "flex min-h-0 flex-1 flex-col",
      )}
    >
      <FrameHeader {...{ context, props, state: s, boxRef, showZoom, allowFullscreen, fullscreen }} />
      {s.activeEngine.notice ? <EngineNotice context={context} notice={s.activeEngine.notice} /> : null}
      <FrameViewportSlot
        boxRef={boxRef}
        renderKey={s.renderKey}
        fullscreen={fullscreen}
        framed={showZoom || replaceViewport}
        replaceViewport={replaceViewport}
        zoomMode={s.zoomState.mode}
        viewport={viewport}
      />
    </div>
  );
}

export default function DiagramFrame({
  context,
  props,
}: Ui.UiReactComponentProps<Ui.UiDiagramFrameProps>): ReactElement | null {
  if (!props) return null;
  return (
    <div className="diagram-frame min-w-0">
      <FrameBody context={context} props={props} allowFullscreen />
    </div>
  );
}
