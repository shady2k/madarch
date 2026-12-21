import { useState, type ReactElement } from "react";
import { cn, type UiButtonProps, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface DiagramProps {
  readonly title: string;
  readonly format: string;
  readonly source: string;
}

type ZoomMode = "actual" | "fit";

interface ZoomState {
  readonly mode: ZoomMode;
  readonly step: number;
}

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
const INITIAL: ZoomState = { mode: "actual", step: NORMAL };

function stepButtons(state: ZoomState) {
  const base = state.mode === "fit" ? NORMAL : state.step;
  const isActualNormal = state.mode === "actual" && state.step === NORMAL;
  const isFit = state.mode === "fit";
  return [
    {
      label: t("zoom-out"),
      text: "−",
      next: { mode: "actual" as const, step: Math.max(0, base - 1) },
      disabled: state.mode === "actual" && state.step === 0,
      pressed: undefined,
    },
    {
      label: t("zoom-in"),
      text: "+",
      next: { mode: "actual" as const, step: Math.min(ZOOM.length - 1, base + 1) },
      disabled: state.mode === "actual" && state.step === ZOOM.length - 1,
      pressed: undefined,
    },
    {
      label: t("actual-size"),
      text: t("actual-size"),
      next: INITIAL,
      disabled: false,
      pressed: isActualNormal,
    },
    {
      label: t("fit"),
      text: t("fit"),
      next: { mode: "fit" as const, step: NORMAL },
      disabled: false,
      pressed: isFit,
    },
  ];
}

function ZoomToolbar({
  context,
  state,
  setState,
}: {
  readonly context: UiComponentContext;
  readonly state: ZoomState;
  readonly setState: (state: ZoomState) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const [percent] = ZOOM[state.step] ?? ZOOM[NORMAL];
  const readout = state.mode === "fit" ? t("fit") : `${String(percent)}%`;
  return (
    <div className="dg-zoom-bar flex items-center gap-1">
      <output className="tabular-nums">{readout}</output>
      {stepButtons(state).map(({ label, text, next, disabled, pressed }) => (
        <Button
          key={label}
          variant={pressed ? "outline" : "ghost"}
          size="sm"
          aria-label={label}
          {...(pressed !== undefined ? { "aria-pressed": pressed } : {})}
          disabled={disabled}
          onClick={() => {
            setState(next);
          }}
        >
          {text}
        </Button>
      ))}
    </div>
  );
}

function ZoomPane({ context, format, source }: DiagramProps & { readonly context: UiComponentContext }): ReactElement {
  const ReadingContent = context.component("ui.reading-content");
  const [state, setState] = useState<ZoomState>(INITIAL);
  const [, zoomClass] = ZOOM[state.step] ?? ZOOM[NORMAL];
  const contentClass =
    state.mode === "fit"
      ? "w-full! [--diagram-svg-max-width:100%]"
      : cn(zoomClass, "w-max! min-w-full [--diagram-svg-max-width:none]");
  return (
    <div className="min-w-0">
      <ZoomToolbar context={context} state={state} setState={setState} />
      <div className="dg-zoom-box max-h-[72vh] overflow-auto" data-diagram-mode={state.mode}>
        <div className={contentClass}>
          <ReadingContent format={format} source={source} />
        </div>
      </div>
    </div>
  );
}

export default function DiagramFrame({ context, props }: UiReactComponentProps<DiagramProps>): ReactElement | null {
  const Dialog = context.component("ui.dialog");
  const Button = context.component<UiButtonProps>("ui.button");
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
