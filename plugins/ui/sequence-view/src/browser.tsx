import { useMemo, useState, type ReactElement } from "react";
import type { UiSheetProps, UiReactComponentProps } from "@madarch/contract-ui";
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
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  return (
    <Sheet
      open
      side="right"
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
    </Sheet>
  );
}

function SequenceTabs(p: SequenceProps): ReactElement {
  const Tabs = p.context.component("ui.tabs");
  const [tab, setTab] = useState("steps");
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-label={t("sequence")}>
      <Tabs
        items={[
          { id: "steps", label: t("steps") },
          { id: "diagram", label: t("diagram") },
          { id: "mermaid", label: t("mermaid") },
        ]}
        activeId={tab}
        label={t("sequence")}
        onSelect={setTab}
      />
      {tab === "mermaid" ? <MermaidSequence {...p} /> : <InteractiveSequence {...p} diagram={tab === "diagram"} />}
    </section>
  );
}

export default function SequenceView({ context }: UiReactComponentProps): ReactElement | null {
  const sequence = useMemo(() => readSequence(context.props), [context.props]);
  const [item, setItem] = useState<SequenceItem>();
  if (!sequence) return null;
  return (
    <>
      <SequenceTabs context={context} sequence={sequence} select={setItem} />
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
