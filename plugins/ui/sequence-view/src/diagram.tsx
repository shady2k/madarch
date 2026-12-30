import type { ReactElement } from "react";
import type { UiButtonProps, UiComponentContext, UiDiagramFrameProps } from "@madarch/contract-ui";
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

export function InteractiveSequence({ context, sequence, select }: SequenceProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-col gap-2">
      <ParticipantButtons context={context} sequence={sequence} select={select} />
      <ol className="m-0 grid list-decimal gap-2 ps-6">
        {sequence.steps.map((step) => (
          <li key={step.id}>
            <Button
              variant="ghost"
              className="whitespace-normal"
              onClick={() => {
                select(step);
              }}
            >
              {step.label}
            </Button>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function MermaidSequence({ context, sequence, select }: SequenceProps): ReactElement {
  const Frame = context.component<UiDiagramFrameProps>("ui.diagram-frame");
  return (
    <Frame
      title={t("sequence")}
      format="mermaid-sequence"
      source={JSON.stringify({ participants: sequence.participants, steps: sequence.diagramSteps })}
      onActivate={({ type, id }) => {
        const items = type === "participant" ? sequence.participants : sequence.steps;
        const item = items.find((candidate) => candidate.id === id);
        if (item) select(item);
      }}
    />
  );
}
