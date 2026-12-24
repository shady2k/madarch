import { useEffect, useState, type ReactElement } from "react";
import {
  colorTheme,
  searchCommands,
  type UiButtonProps,
  type UiComponentType,
  type UiInputProps,
  type UiInspection,
  type UiInspectorProps,
  type UiReactComponentProps,
  type UiTabsProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const tabs = ["tree", "properties", "description"] as const;
type Tab = (typeof tabs)[number];
type Props = UiReactComponentProps<UiInspectorProps>;

function useInspector() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const unregister = searchCommands.register({
      id: "ui.component-inspector",
      label: () => t("title"),
      run: () => {
        setOpen(true);
      },
    });
    const keydown = (event: KeyboardEvent) => {
      if (
        event.altKey &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.code === "KeyI" &&
        !event.repeat
      ) {
        event.preventDefault();
        setOpen((value) => !value);
      } else if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", keydown);
    return () => {
      unregister();
      window.removeEventListener("keydown", keydown);
    };
  }, []);
  return {
    open,
    close: () => {
      setOpen(false);
    },
  };
}

function useSnapshot({ read, watch }: UiInspectorProps) {
  const [items, setItems] = useState(read);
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

function detail(item: UiInspection | undefined) {
  return item
    ? ([
        [t("path"), item.path],
        [t("size"), item.size],
        [t("padding"), item.padding],
        [t("gap"), item.gap],
        [t("props"), item.props],
      ] as const)
    : [];
}

type Kit = Props["context"];

const indents = ["ps-0", "ps-2", "ps-4", "ps-6", "ps-8", "ps-10", "ps-12", "ps-14", "ps-16"];
const indent = (path: string) => indents[Math.min(8, path.split(" / ").length - 1)];

function TreeRow({
  Button,
  item,
  active,
  select,
}: {
  Button: UiComponentType<UiButtonProps>;
  item: UiInspection;
  active: string | undefined;
  select: (id: string) => void;
}) {
  return (
    <li className={indent(item.path)}>
      <Button
        variant="ghost"
        size="sm"
        title={item.path}
        aria-pressed={active === item.path}
        onClick={() => {
          select(item.path);
        }}
      >
        {item.id}
      </Button>
    </li>
  );
}

function Tree({
  context,
  items,
  active,
  select,
}: {
  context: Kit;
  items: UiInspection[];
  active: string | undefined;
  select: (id: string) => void;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  const Input = context.component<UiInputProps>("ui.input");
  const [query, setQuery] = useState("");
  return (
    <>
      <h2>{t("tree")}</h2>
      <Input
        type="search"
        aria-label={t("search")}
        placeholder={t("search")}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
      <ul className="m-0 list-none p-0">
        {items
          .filter((item) => item.path.toLowerCase().includes(query.trim().toLowerCase()))
          .map((item) => (
            <TreeRow key={item.path} {...{ Button, item, active, select }} />
          ))}
      </ul>
    </>
  );
}

function Properties({ details }: { details: ReturnType<typeof detail> }) {
  return details.length ? (
    <dl>
      {details.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd className="break-all">{value}</dd>
        </div>
      ))}
    </dl>
  ) : (
    <p>{t("select")}</p>
  );
}

function Columns({
  context,
  items,
  active,
  select,
  info,
}: {
  context: Kit;
  items: UiInspection[];
  active: UiInspection | undefined;
  select: (path: string) => void;
  info: string;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const [tab, setTab] = useState<string>("tree");
  const copy = [info, ...detail(active).map(([label, value]) => `${label}: ${value}`)].join("\n");
  const shown = (id: Tab) => (tab === id ? "block" : "hidden md:block");
  return (
    <>
      <div className="md:hidden">
        <Tabs label={t("title")} items={tabs.map((id) => ({ id, label: t(id) }))} activeId={tab} onSelect={setTab} />
      </div>
      <div className="grid min-h-0 grid-cols-1 md:grid-cols-3" data-testid="component-inspector-columns">
        <section aria-label={t("tree")} className={`${shown("tree")} min-w-0 overflow-auto p-3`}>
          <Tree context={context} items={items} active={active?.path} select={select} />
        </section>
        <section aria-label={t("properties")} className={`${shown("properties")} min-w-0 overflow-auto p-3`}>
          <h2>{t("properties")}</h2>
          <Properties details={detail(active)} />
        </section>
        <section aria-label={t("discussion")} className={`${shown("description")} min-w-0 overflow-auto p-3`}>
          <h2>{t("discussion")}</h2>
          <pre className="whitespace-pre-wrap break-words">{copy}</pre>
          <Button variant="outline" aria-label={t("copy")} title={t("copy")} copyValue={copy} />
        </section>
      </div>
    </>
  );
}

function Outline({ rect }: { rect: UiInspection["rect"] }) {
  return (
    <rect
      aria-hidden="true"
      data-testid="component-inspector-outline"
      x={rect.left}
      y={rect.top}
      width={rect.width}
      height={rect.height}
      fill="none"
      stroke="currentColor"
      strokeDasharray="5 4"
    />
  );
}

function buildInfo(sha?: string) {
  const build = sha && /^[0-9a-f]{7,40}$/i.test(sha) ? sha.slice(0, 7) : t("unknown-build");
  return `madarch · ${build} · ${String(window.innerWidth)} × ${String(window.innerHeight)} · ${t(colorTheme.read())}`;
}

type HeaderProps = {
  context: Kit;
  collapsed: boolean;
  outlines: boolean;
  close: () => void;
  setCollapsed: (v: boolean) => void;
  setOutlines: (v: boolean) => void;
};
function PanelHeader({ context, collapsed, outlines, close, setCollapsed, setOutlines }: HeaderProps) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <header className="flex flex-wrap items-center justify-between gap-2 p-3">
      <strong>{t("title")}</strong>
      <div className="flex flex-wrap gap-1">
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={outlines}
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
        <Button variant="outline" size="sm" onClick={close}>
          {t("exit")}
        </Button>
      </div>
    </header>
  );
}

function Panel({ context, props, close }: { context: Kit; props: UiInspectorProps; close: () => void }): ReactElement {
  const [collapsed, setCollapsed] = useState(false);
  const [outlines, setOutlines] = useState(false);
  const [selected, setSelected] = useState("");
  const items = useSnapshot(props);
  const active = items.find((item) => item.path === selected) ?? items[0];
  return (
    <div data-testid="component-inspector">
      <svg aria-hidden="true" className="pointer-events-none fixed inset-0 z-[69] size-full text-ink">
        {items
          .filter((item) => outlines || item === active)
          .map(({ path, rect }) => (
            <Outline key={path} rect={rect} />
          ))}
      </svg>
      <section
        aria-label={t("title")}
        className="fixed inset-x-0 bottom-0 z-[70] flex max-h-[65dvh] flex-col border-t border-line bg-page text-ink shadow-[var(--shadow-high)]"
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

export default function ComponentInspector(args: Props): ReactElement | null {
  const { open, close } = useInspector();
  return open && args.props ? <Panel context={args.context} props={args.props} close={close} /> : null;
}
