import { useEffect, useState, type ReactElement } from "react";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiInspection,
  type UiInspectorProps,
} from "@madarch/contract-ui";
import { Columns } from "./columns.tsx";
import { buildInfo } from "./format.ts";
import { t } from "./messages.ts";
import { usePointerSelection } from "./pointer.ts";

function useSnapshot({ read, watch }: UiInspectorProps): UiInspection[] {
  const [items, setItems] = useState<UiInspection[]>(read);
  useEffect(() => {
    let frame = 0;
    const refresh = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setItems(read());
      });
    };
    const stop = watch(refresh);
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [read, watch]);
  return items;
}

interface HeaderProps {
  readonly context: UiComponentContext;
  readonly collapsed: boolean;
  readonly outlines: boolean;
  readonly close: () => void;
  readonly setCollapsed: (value: boolean) => void;
  readonly setOutlines: (value: boolean) => void;
}

function PanelTitle({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-row)] bg-[var(--facet-arch)] text-page max-[520px]:size-7">
        <Icon name="puzzle" size={16} />
      </span>
      <div className="min-w-0">
        <p className="m-0 text-small font-semibold text-ink">
          <span className="max-[520px]:hidden">{t("title")}</span>
          <span className="min-[521px]:hidden">{t("title-short")}</span>
        </p>
        <p className="m-0 text-meta text-muted max-[520px]:hidden">{t("hint")}</p>
      </div>
    </div>
  );
}

function PanelHeader({ context, collapsed, outlines, close, setCollapsed, setOutlines }: HeaderProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-1 gap-y-2 border-b border-line bg-[var(--surface-soft)] px-3 py-2.5 max-[520px]:gap-2 max-[520px]:px-2 max-[520px]:py-2">
      <PanelTitle context={context} />
      <div className="flex items-center gap-1 max-[520px]:order-3 max-[520px]:w-full max-[520px]:gap-2 min-[521px]:order-none min-[521px]:ml-1">
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={outlines}
          className={cn(
            outlines &&
              "!border-[var(--facet-arch)] !bg-[var(--facet-arch)] !text-page hover:!bg-[var(--facet-arch)] hover:!text-page",
          )}
          onClick={() => {
            setOutlines(!outlines);
          }}
        >
          {t("outlines")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={!collapsed}
          onClick={() => {
            setCollapsed(!collapsed);
          }}
        >
          {t(collapsed ? "expand" : "collapse")}
        </Button>
      </div>
      <Button variant="outline" size="sm" className="max-[520px]:order-2 min-[521px]:order-none" onClick={close}>
        {t("exit")}
      </Button>
    </header>
  );
}

export function Panel({
  context,
  props,
  close,
}: {
  readonly context: UiComponentContext;
  readonly props: UiInspectorProps;
  readonly close: () => void;
}): ReactElement {
  const [collapsed, setCollapsed] = useState(false);
  const [outlines, setOutlines] = useState(false);
  const items = useSnapshot(props);
  const { selected, setSelected, hover, rootRef } = usePointerSelection(props.pick);
  const active = items.find((item) => item.path === selected) ?? items[0];
  const shownItems = items.filter((item) => outlines || item.path === active?.path || item.path === hover?.path);
  const focus = { active: active?.path, hover };
  return (
    <div ref={rootRef} data-testid="component-inspector">
      {props.renderOutlines(shownItems, focus)}
      <section
        data-testid="component-inspector-panel"
        aria-label={t("title")}
        className="fixed bottom-4 left-1/2 z-[70] flex max-h-[min(78dvh,310px)] w-[calc(100%_-_32px)] max-w-[1060px] -translate-x-1/2 flex-col overflow-hidden rounded-[var(--radius-page)] border border-[var(--border-strong)] bg-[var(--surface-menu)] p-4 text-ink shadow-[var(--shadow-high)] max-[520px]:bottom-2 max-[520px]:max-h-[78dvh] max-[520px]:w-[calc(100%_-_16px)] max-[520px]:p-2"
      >
        <PanelHeader {...{ context, collapsed, outlines, close, setCollapsed, setOutlines }} />
        {collapsed ? null : (
          <Columns
            context={context}
            items={items}
            active={active}
            select={setSelected}
            info={buildInfo(props.buildSha)}
          />
        )}
      </section>
    </div>
  );
}
