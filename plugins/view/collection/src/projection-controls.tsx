import { useState, type ReactElement } from "react";
import type { UiButtonProps, UiChoiceMenuProps, UiComponentContext } from "@madarch/contract-ui";
import { RelatedFilter } from "./related-filter.tsx";
import { t } from "./messages.ts";
import type { Projection } from "./projection-state.ts";

interface Props {
  readonly context: UiComponentContext;
  readonly projection: Projection;
}

const viewLabels = () => ({ list: t("list"), board: t("board"), tree: t("tree"), treemap: t("treemap") });

function AboutViewSection({ context, projection: p }: Props): ReactElement {
  const Disclosure = context.component("ui.disclosure");
  const views = viewLabels();
  return (
    <Disclosure label={t("about-view")}>
      <p className="m-0 text-small text-secondary">
        {t("about-view-summary", {
          view: views[p.view],
          views: p.views.map((id) => views[id]).join(", "),
        })}
      </p>
    </Disclosure>
  );
}

function Options({ context, projection: p }: Props): ReactElement {
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const labels: Record<string, string> = {
    status: t("status"),
    priority: t("priority"),
    lines: t("lines"),
    bytes: t("bytes"),
  };
  const options = (fields: readonly { name: string }[]) =>
    fields.map(({ name }) => ({ value: name, label: labels[name] ?? name }));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {p.caps.columns.length > 0 && (
          <Choice
            label={t("column-field")}
            value={p.column}
            options={options(p.caps.columns)}
            onChange={(value) => {
              p.change("column", value);
            }}
          />
        )}
        {p.caps.measures.length > 0 && (
          <Choice
            label={t("area-measure")}
            value={p.measure}
            options={options(p.caps.measures)}
            onChange={(value) => {
              p.change("measure", value);
            }}
          />
        )}
        {p.caps.relationKey && <RelatedFilter key={p.related} context={context} projection={p} />}
      </div>
      <AboutViewSection context={context} projection={p} />
    </div>
  );
}

export function ProjectionControls({ context, projection: p }: Props): ReactElement {
  const [open, setOpen] = useState(false);
  const Tabs = context.component("ui.tabs");
  const Button = context.component<UiButtonProps>("ui.button");
  const labels = viewLabels();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {p.views.length > 1 && (
          <Tabs
            label={t("views")}
            activeId={p.view}
            items={p.views.map((id) => ({ id, label: labels[id] }))}
            onSelect={(id: string) => {
              p.change("view", id);
            }}
          />
        )}
        <Button
          variant="outline"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {t("configure")}
        </Button>
      </div>
      {open && <Options context={context} projection={p} />}
    </div>
  );
}
