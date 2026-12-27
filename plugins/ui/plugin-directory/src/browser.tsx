import { useRef, type ReactElement, type ReactNode } from "react";
import { messages } from "@madarch/contract-i18n";
import type {
  UiButtonProps,
  UiIconProps,
  UiPluginDirectoryItem,
  UiPluginDirectoryProps,
  UiPluginSwitchProps,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
import { SelectionDirectory } from "./selection.tsx";

const t = messages("ui.plugin-directory", { en, ru });

type RowProps = {
  readonly context: UiReactComponentProps["context"];
  readonly item: UiPluginDirectoryItem;
  readonly onChange: NonNullable<UiPluginDirectoryProps["onChange"]>;
};

const ROW_GRID =
  "ui-plugin-directory-row relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto_1rem] items-start gap-x-3 gap-y-1 py-2.5 " +
  "md:min-h-[53px] md:grid-cols-[minmax(7rem,11rem)_minmax(0,1fr)_4.5rem_2rem_2.75rem_1rem] md:items-center md:py-2";
const HEAD_GRID =
  "hidden min-h-7 grid-cols-[minmax(7rem,11rem)_minmax(0,1fr)_4.5rem_2rem_2.75rem_1rem] items-center gap-x-3 " +
  "border-b border-line text-small text-muted md:grid";

function AboutButton({ context, item }: Pick<RowProps, "context" | "item">): ReactElement | null {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const trigger = useRef<HTMLButtonElement>(null);
  const { label, aboutHref, onAbout } = item;
  const about = t("about", { name: label });
  if (aboutHref) {
    return (
      <Button href={aboutHref} size="icon-sm" variant="ghost" aria-label={about} title={about} className="shrink-0">
        <Icon name="info" size={16} />
      </Button>
    );
  }
  if (!onAbout) return null;
  return (
    <Button
      ref={trigger}
      size="icon-sm"
      variant="ghost"
      aria-label={about}
      title={about}
      className="shrink-0"
      onClick={() => {
        if (trigger.current) onAbout(trigger.current);
      }}
    >
      <Icon name="info" size={16} />
    </Button>
  );
}

function RowTitleControl({
  context,
  item,
  hideAbout,
  underline,
}: {
  readonly context: RowProps["context"];
  readonly item: UiPluginDirectoryItem;
  readonly hideAbout: boolean;
  readonly underline: "always" | "hover";
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const trigger = useRef<HTMLButtonElement>(null);
  const targetHref = item.href ?? (hideAbout ? item.aboutHref : undefined);
  if (targetHref) {
    return (
      <Button
        href={targetHref}
        variant="link"
        underline={underline}
        size="content"
        className="min-w-0 text-body text-ink"
      >
        {item.label}
      </Button>
    );
  }
  if (hideAbout && item.onAbout) {
    return (
      <Button
        ref={trigger}
        variant="link"
        underline={underline}
        size="content"
        className="min-w-0 text-body text-ink"
        onClick={() => {
          if (trigger.current) item.onAbout?.(trigger.current);
        }}
      >
        {item.label}
      </Button>
    );
  }
  return <span className="min-w-0 text-body font-medium text-ink">{item.label}</span>;
}

function RowTitle({
  context,
  item,
  hideAbout,
  plainLinks,
}: Pick<RowProps, "context" | "item"> & {
  readonly hideAbout: boolean;
  readonly plainLinks: boolean;
}): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  const underline = plainLinks ? "hover" : "always";
  return (
    <div className="flex min-w-0 items-center gap-2 [overflow-wrap:anywhere]">
      {item.icon ? <Icon name={item.icon} className="shrink-0 text-muted" /> : null}
      <RowTitleControl context={context} item={item} hideAbout={hideAbout} underline={underline} />
      {hideAbout ? null : <AboutButton context={context} item={item} />}
    </div>
  );
}

function RowChevron({ context }: Pick<RowProps, "context">): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Icon
      name="chevron-right"
      size={14}
      className="col-start-3 row-start-1 shrink-0 self-center justify-self-end text-muted md:col-start-6"
      decorative
      data-testid="plugin-row-chevron"
    />
  );
}

function RowMeta({
  item,
  metaLabel,
  hasDescription,
}: {
  readonly item: UiPluginDirectoryItem;
  readonly metaLabel: string | undefined;
  readonly hasDescription: boolean;
}): ReactElement | null {
  if (!item.meta) return null;
  const rowStart = hasDescription ? "row-start-3" : "row-start-2";
  return (
    <div
      className={`col-start-1 ${rowStart} min-w-0 text-small tabular-nums md:col-start-3 md:row-start-1 md:justify-self-end`}
    >
      {metaLabel ? <span className="md:hidden">{metaLabel} · </span> : null}
      {item.meta as ReactNode}
    </div>
  );
}

function RowPin({
  item,
  hasDescription,
}: {
  readonly item: UiPluginDirectoryItem;
  readonly hasDescription: boolean;
}): ReactElement | null {
  if (!item.pin) return null;
  const rowStart = hasDescription ? "row-start-3" : "row-start-2";
  return (
    <div className={`col-start-2 ${rowStart} justify-self-end md:col-start-4 md:row-start-1`}>
      {item.pin as ReactNode}
    </div>
  );
}

function RowSwitch({
  context,
  item,
  onChange,
  detailsOnRequest,
}: RowProps & { readonly detailsOnRequest: boolean | undefined }): ReactElement | null {
  if (!item.state) return null;
  const Switch = context.component<UiPluginSwitchProps>("ui.plugin-switch");
  const inline = detailsOnRequest === true;
  return (
    <div className={inline ? "contents" : "col-start-2 row-start-1 justify-self-end md:col-start-5 md:row-start-1"}>
      <Switch
        state={item.state}
        {...(item.dependenciesToEnable ? { dependenciesToEnable: item.dependenciesToEnable } : {})}
        {...(item.dependents ? { dependents: item.dependents } : {})}
        {...(item.retainsRecords ? { retainsRecords: item.retainsRecords } : {})}
        {...(detailsOnRequest !== undefined ? { detailsOnRequest } : {})}
        {...(inline
          ? {
              detailsInline: true,
              toggleClassName: "col-start-2 row-start-1 justify-self-end md:col-start-5 md:row-start-1",
              detailsClassName: "col-span-full mt-1.5 w-full",
            }
          : {})}
        label={item.label}
        onChange={(enabled) => {
          onChange(item.id, enabled);
        }}
      />
    </div>
  );
}

function PluginRow({
  context,
  item,
  metaLabel,
  hideAbout,
  plainLinks,
  detailsOnRequest,
  onChange,
}: RowProps & {
  readonly metaLabel: string | undefined;
  readonly hideAbout: boolean;
  readonly plainLinks: boolean;
  readonly detailsOnRequest: boolean | undefined;
}): ReactElement {
  const hasDescription = Boolean(item.description);
  return (
    <li data-testid={item.testId} className={ROW_GRID}>
      <div className="col-start-1 row-start-1 min-w-0">
        <RowTitle context={context} item={item} hideAbout={hideAbout} plainLinks={plainLinks} />
      </div>
      {item.description ? (
        <p className="col-span-2 col-start-1 row-start-2 m-0 min-w-0 text-small text-secondary [overflow-wrap:anywhere] md:col-span-1 md:col-start-2 md:row-start-1">
          {item.description}
        </p>
      ) : null}
      <RowMeta item={item} metaLabel={metaLabel} hasDescription={hasDescription} />
      <RowPin item={item} hasDescription={hasDescription} />
      <RowSwitch context={context} item={item} onChange={onChange} detailsOnRequest={detailsOnRequest} />
      <RowChevron context={context} />
    </li>
  );
}

function DirectoryRows({
  context,
  items,
  metaLabel,
  hideAbout,
  plainLinks,
  detailsOnRequest,
  onChange,
}: {
  readonly context: RowProps["context"];
  readonly items: readonly UiPluginDirectoryItem[];
  readonly metaLabel: string | undefined;
  readonly hideAbout: boolean;
  readonly plainLinks: boolean;
  readonly detailsOnRequest: boolean | undefined;
  readonly onChange: NonNullable<UiPluginDirectoryProps["onChange"]>;
}): ReactElement {
  return (
    <ul className="m-0 list-none divide-y divide-line p-0">
      {items.map((item) => (
        <PluginRow
          key={item.id}
          context={context}
          item={item}
          metaLabel={metaLabel}
          hideAbout={hideAbout}
          plainLinks={plainLinks}
          detailsOnRequest={detailsOnRequest}
          onChange={onChange}
        />
      ))}
    </ul>
  );
}

function DirectoryHeader({
  columns,
  metaLabel,
}: {
  readonly columns: UiPluginDirectoryProps["columns"];
  readonly metaLabel: string | undefined;
}): ReactElement | null {
  const meta = columns?.meta ?? metaLabel;
  if (!columns && !meta) return null;
  return (
    <div className={HEAD_GRID}>
      {columns?.type ? <span className="col-start-1">{columns.type}</span> : null}
      {columns?.description ? <span className="col-start-2">{columns.description}</span> : null}
      {meta ? <span className="col-start-3 justify-self-end">{meta}</span> : null}
      {columns?.enabled ? <span className="col-start-5 justify-self-end">{columns.enabled}</span> : null}
    </div>
  );
}

function PluginsDirectory({ context, props }: UiReactComponentProps<UiPluginDirectoryProps>): ReactElement | null {
  const input = props;
  if (!input?.groups || !input.onChange) return null;
  const onChange = input.onChange;
  const Card = context.component("ui.card");
  const groups = input.groups.filter((group) => group.items.length > 0);
  const hideAbout = input.hideAbout === true;
  const plainLinks = input.plainLinks === true;
  const metaLabel = input.columns?.meta ?? input.metaLabel;
  return (
    <div className="grid min-w-0 gap-3">
      {input.controls as ReactNode}
      {groups.length === 0 ? (
        <p role="status" className="m-0 text-small text-muted">
          {input.emptyMessage ?? t("empty")}
        </p>
      ) : null}
      {groups.map((group) => {
        const content = (
          <>
            <DirectoryHeader columns={input.columns} metaLabel={input.metaLabel} />
            <DirectoryRows
              context={context}
              items={group.items}
              metaLabel={metaLabel}
              hideAbout={hideAbout}
              plainLinks={plainLinks}
              detailsOnRequest={input.detailsOnRequest}
              onChange={onChange}
            />
          </>
        );
        return group.title ? (
          <Card key={group.id} title={group.title} content={content} />
        ) : (
          <div key={group.id} className="min-w-0 border-y border-line">
            {content}
          </div>
        );
      })}
    </div>
  );
}

export default function PluginDirectory(props: UiReactComponentProps<UiPluginDirectoryProps>): ReactElement | null {
  return props.props?.mode === "selection" ? <SelectionDirectory {...props} /> : <PluginsDirectory {...props} />;
}
