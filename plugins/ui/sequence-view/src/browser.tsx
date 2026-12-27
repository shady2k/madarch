import { useMemo, useState, type ReactElement, type ReactNode } from "react";
import type { UiDialogProps, UiReactComponentProps, UiTabsProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { readSequence, type SequenceItem } from "./data.ts";
import { InteractiveSequence, MermaidSequence, type SequenceProps } from "./diagram.tsx";

function Details({
  item,
  context,
  close,
}: {
  readonly item: SequenceItem;
  readonly context: SequenceProps["context"];
  readonly close: () => void;
}): ReactElement {
  const Dialog = context.component<UiDialogProps>("ui.dialog");
  return (
    <Dialog
      open
      title={item.title ?? item.label}
      closeLabel={t("close")}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {item.note && <p>{item.note}</p>}
      {item.targetRef && <p>{item.targetRef}</p>}
      {item.href && (
        <a className="underline" href={item.href} onClick={close}>
          {t("open-target")}
        </a>
      )}
    </Dialog>
  );
}

function SequenceTabs(p: SequenceProps & { readonly stepsContent?: ReactNode }): ReactElement {
  const Tabs = p.context.component<UiTabsProps>("ui.tabs");
  const [tab, setTab] = useState("steps");
  const steps = p.stepsContent ?? <InteractiveSequence {...p} />;
  if (!p.sequence.diagramSteps.length || p.context.rendererFormats?.has("mermaid-sequence") === false)
    return <>{steps}</>;
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-label={t("sequence")}>
      <Tabs
        items={[
          { id: "steps", label: t("steps") },
          { id: "diagram", label: t("diagram") },
        ]}
        activeId={tab}
        label={t("sequence")}
        onSelect={setTab}
      />
      {tab === "diagram" ? <MermaidSequence {...p} /> : steps}
    </section>
  );
}

export default function SequenceView({ context, props }: UiReactComponentProps): ReactElement | null {
  const input = props ?? context.props;
  const sequence = useMemo(() => readSequence(input), [input]);
  const stepsContent = input?.children as ReactNode;
  const [item, setItem] = useState<SequenceItem>();
  if (!sequence) return stepsContent == null ? null : <>{stepsContent}</>;
  return (
    <>
      <SequenceTabs context={context} sequence={sequence} select={setItem} stepsContent={stepsContent} />
      {item && (
        <Details
          item={item}
          context={context}
          close={() => {
            setItem(undefined);
          }}
        />
      )}
    </>
  );
}
