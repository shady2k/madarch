import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { Sequence, SequenceItem } from "./data.ts";

export interface SequenceProps {
  readonly context: UiComponentContext;
  readonly sequence: Sequence;
  readonly select: (item: SequenceItem) => void;
}

function ParticipantButtons({ context, sequence, select }: SequenceProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap gap-2">
      {sequence.participants.map((p) => (
        <Button
          key={p.id}
          variant="outline"
          onClick={() => {
            select(p);
          }}
        >
          {p.label}
        </Button>
      ))}
    </div>
  );
}

export function InteractiveSequence({
  context,
  sequence,
  select,
  diagram,
}: SequenceProps & {
  readonly diagram: boolean;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-col gap-2">
      <ParticipantButtons context={context} sequence={sequence} select={select} />
      <ol className="m-0 grid gap-2 p-0">
        {sequence.steps.map((step) => (
          <li
            key={step.id}
            className="grid grid-cols-[1fr_2fr_1fr] items-center gap-2 rounded-md border border-line p-2"
          >
            <span className="break-words">{sequence.labels.get(step.from)}</span>
            <Button
              variant="ghost"
              className="whitespace-normal"
              onClick={() => {
                select(step);
              }}
            >
              {diagram ? `→ ${step.label}` : step.label}
            </Button>
            <span className="break-words">{sequence.labels.get(step.to)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function MermaidSequence({ context, sequence, select }: SequenceProps): ReactElement {
  const Frame = context.component("ui.diagram-frame");
  const activate = (target: EventTarget) => {
    if (!(target instanceof Element)) return;
    const id = target.closest("[data-diagram-id]")?.getAttribute("data-diagram-id");
    if (!id) return;
    const item = sequence.steps.find((step) => step.id === id) ?? sequence.participants.find((p) => p.id === id);
    if (item) select(item);
  };
  return (
    <div
      onClick={(event) => {
        activate(event.target);
      }}
      onKeyDown={(event) => {
        if (
          event.target instanceof Element &&
          event.target.matches("[data-diagram-id]") &&
          (event.key === "Enter" || event.key === " ")
        ) {
          event.preventDefault();
          activate(event.target);
        }
      }}
      className="[&_[data-diagram-id]]:cursor-pointer"
    >
      <Frame
        title={t("sequence")}
        format="mermaid-sequence"
        source={JSON.stringify({ participants: sequence.participants, steps: sequence.steps })}
      />
    </div>
  );
}
