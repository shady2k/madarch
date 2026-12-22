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

export function InteractiveSequence({ context, sequence, select }: SequenceProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-col gap-2">
      <ParticipantButtons context={context} sequence={sequence} select={select} />
      <ol className="m-0 grid gap-2 p-0">
        {sequence.steps.map((step) => (
          <li
            key={step.id}
            className="grid grid-cols-[1fr_2fr_1fr] items-center gap-2 rounded-[var(--radius-row)] border border-line bg-[var(--surface-card)] p-2"
          >
            <span className="break-words">{sequence.labels.get(step.from)}</span>
            <Button
              variant="ghost"
              className="whitespace-normal"
              onClick={() => {
                select(step);
              }}
            >
              {step.label}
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
  const binding = "[data-et][data-diagram-id]";
  const activate = (target: EventTarget) => {
    if (!(target instanceof Element)) return;
    const bound = target.closest(binding);
    const id = bound?.getAttribute("data-diagram-id");
    const type = bound?.getAttribute("data-et");
    if (type !== "participant" && type !== "message") return;
    const items = type === "participant" ? sequence.participants : sequence.steps;
    const item = items.find((candidate) => candidate.id === id);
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
          event.target.matches(binding) &&
          (event.key === "Enter" || event.key === " ")
        ) {
          event.preventDefault();
          activate(event.target);
        }
      }}
    >
      <Frame
        title={t("sequence")}
        format="mermaid-sequence"
        source={JSON.stringify({ participants: sequence.participants, steps: sequence.steps })}
      />
    </div>
  );
}
