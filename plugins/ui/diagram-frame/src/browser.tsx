import { useState, type ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

interface DiagramProps {
  readonly title: string;
  readonly format: string;
  readonly source: string;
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

function ZoomToolbar({
  context,
  step,
  setStep,
}: {
  readonly context: UiComponentContext;
  readonly step: number;
  readonly setStep: (step: number) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const [percent] = ZOOM[step] ?? ZOOM[NORMAL];
  const buttons = [
    { label: t("zoom-out"), text: "−", next: step - 1, disabled: step === 0 },
    { label: t("zoom-in"), text: "+", next: step + 1, disabled: step === ZOOM.length - 1 },
    { label: t("actual-size"), text: t("actual-size"), next: NORMAL, disabled: false },
  ];
  return (
    <div className="dg-zoom-bar flex items-center gap-1">
      <output className="tabular-nums">{percent}%</output>
      {buttons.map(({ label, text, next, disabled }) => (
        <Button
          key={label}
          variant="ghost"
          size="sm"
          aria-label={label}
          disabled={disabled}
          onClick={() => {
            setStep(next);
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
  const [step, setStep] = useState(NORMAL);
  const [, className] = ZOOM[step] ?? ZOOM[NORMAL];
  return (
    <div className="min-w-0">
      <ZoomToolbar context={context} step={step} setStep={setStep} />
      <div className="dg-zoom-box max-h-[72vh] overflow-auto">
        <div className={className}>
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
