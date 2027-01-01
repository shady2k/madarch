import { useState, type ReactElement } from "react";
import type { UiComponentContext, UiInspection, UiTabsProps } from "@madarch/contract-ui";
import { copyText } from "./format.ts";
import { Discussion } from "./discussion.tsx";
import { t } from "./messages.ts";
import { Properties } from "./properties.tsx";
import { Tree } from "./tree.tsx";

const discussionLayout = "min-[841px]:flex min-[841px]:flex-col min-[841px]:pl-4";
const tabs = ["tree", "properties", "description"] as const;
type Tab = (typeof tabs)[number];

function shown(tab: Tab, active: Tab): string {
  return tab === active ? "block" : "hidden min-[841px]:block";
}

function selectTab(id: string, setTab: (tab: Tab) => void): void {
  if (tabs.includes(id as Tab)) setTab(id as Tab);
}

interface ColumnsProps {
  readonly context: UiComponentContext;
  readonly items: readonly UiInspection[];
  readonly active: UiInspection | undefined;
  readonly select: (path: string) => void;
  readonly info: string;
}

export function Columns({ context, items, active, select, info }: ColumnsProps): ReactElement {
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const [tab, setTab] = useState<Tab>("tree");
  const copy = copyText(info, active);
  const section = "min-h-0 min-w-0 overflow-auto pt-3 min-[841px]:pt-0";
  return (
    <div className="mt-4 flex min-h-0 flex-1 flex-col max-[520px]:mt-2">
      <div className="min-[841px]:hidden">
        <Tabs
          label={t("title")}
          items={tabs.map((id) => ({ id, label: t(id) }))}
          activeId={tab}
          onSelect={(id) => {
            selectTab(id, setTab);
          }}
        />
      </div>
      <div
        className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden min-[841px]:grid-cols-[29%_38%_33%]"
        data-testid="component-inspector-columns"
      >
        <section
          aria-label={t("components")}
          className={`${shown("tree", tab)} ${section} min-[841px]:flex min-[841px]:flex-col min-[841px]:overflow-hidden min-[841px]:border-r min-[841px]:border-line min-[841px]:pr-4`}
        >
          <Tree context={context} items={items} active={active?.path} select={select} />
        </section>
        <section
          aria-label={t("properties")}
          className={`${shown("properties", tab)} ${section} min-[841px]:border-r min-[841px]:border-line min-[841px]:px-4`}
        >
          <Properties context={context} item={active} />
        </section>
        <section aria-label={t("discussion")} className={`${shown("description", tab)} ${section} ${discussionLayout}`}>
          <Discussion context={context} copy={copy} />
        </section>
      </div>
    </div>
  );
}
