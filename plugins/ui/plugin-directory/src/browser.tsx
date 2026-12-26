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
  "ui-plugin-directory-row grid min-w-0 grid-cols-[minmax(0,1fr)_auto_1rem] items-start gap-x-3 gap-y-1 py-2.5 " +
  "min-[741px]:min-h-[53px] min-[741px]:grid-cols-[minmax(7rem,11rem)_minmax(0,1fr)_4.5rem_2rem_2.75rem_1rem] min-[741px]:items-center min-[741px]:py-2";
const HEAD_GRID =
  "hidden min-h-7 grid-cols-[minmax(7rem,11rem)_minmax(0,1fr)_4.5rem_2rem_2.75rem_1rem] items-center gap-x-3 " +
  "border-b border-line text-small text-muted min-[741px]:grid";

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

function RowTitle({ context, item }: Pick<RowProps, "context" | "item">): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const { label, href, icon } = item;
  return (
    <div className="flex min-w-0 items-center gap-2 [overflow-wrap:anywhere]">
      {icon ? <Icon name={icon} className="shrink-0 text-muted" /> : null}
      {href ? (
        <Button href={href} variant="link" size="content" className="min-w-0 text-body text-ink">
          {label}
        </Button>
      ) : (
        <span className="min-w-0 text-body font-medium text-ink">{label}</span>
      )}
      <AboutButton context={context} item={item} />
    </div>
  );
}

function RowChevron({ context }: Pick<RowProps, "context">): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Icon
      name="chevron-right"
      size={14}
      className="col-start-3 row-start-1 shrink-0 self-center justify-self-end text-muted min-[741px]:col-start-6"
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
      className={`col-start-1 ${rowStart} min-w-0 text-small tabular-nums min-[741px]:col-start-3 min-[741px]:row-start-1 min-[741px]:justify-self-end`}
    >
      {metaLabel ? <span className="min-[741px]:hidden">{metaLabel} · </span> : null}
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
    <div className={`col-start-2 ${rowStart} justify-self-end min-[741px]:col-start-4 min-[741px]:row-start-1`}>
      {item.pin as ReactNode}
    </div>
  );
}

function RowSwitch({ context, item, onChange }: RowProps): ReactElement | null {
  if (!item.state) return null;
  const Switch = context.component<UiPluginSwitchProps>("ui.plugin-switch");
  return (
    <Switch
      state={item.state}
      {...(item.dependenciesToEnable ? { dependenciesToEnable: item.dependenciesToEnable } : {})}
      {...(item.dependents ? { dependents: item.dependents } : {})}
      {...(item.retainsRecords ? { retainsRecords: item.retainsRecords } : {})}
      {...(item.retainedMessage ? { retainedMessage: item.retainedMessage } : {})}
      label={item.label}
      onChange={(enabled) => {
        onChange(item.id, enabled);
      }}
    />
  );
}

function PluginRow({
  context,
  item,
  metaLabel,
  onChange,
}: RowProps & { readonly metaLabel: string | undefined }): ReactElement {
  const hasDescription = Boolean(item.description);
  const hasBelow = Boolean(item.meta || item.pin);
  return (
    <li
      data-testid={item.testId}
      data-has-description={hasDescription ? "true" : undefined}
      data-has-below={hasBelow ? "true" : undefined}
      className={ROW_GRID}
    >
      <div className="col-start-1 row-start-1 min-w-0">
        <RowTitle context={context} item={item} />
      </div>
      {item.description ? (
        <p className="col-span-2 col-start-1 row-start-2 m-0 min-w-0 text-small text-secondary [overflow-wrap:anywhere] min-[741px]:col-span-1 min-[741px]:col-start-2 min-[741px]:row-start-1">
          {item.description}
        </p>
      ) : null}
      <RowMeta item={item} metaLabel={metaLabel} hasDescription={hasDescription} />
      <RowPin item={item} hasDescription={hasDescription} />
      <RowSwitch context={context} item={item} onChange={onChange} />
      <RowChevron context={context} />
    </li>
  );
}

function DirectoryRows({
  context,
  items,
  metaLabel,
  onChange,
}: {
  readonly context: RowProps["context"];
  readonly items: readonly UiPluginDirectoryItem[];
  readonly metaLabel: string | undefined;
  readonly onChange: NonNullable<UiPluginDirectoryProps["onChange"]>;
}): ReactElement {
  return (
    <ul className="m-0 list-none divide-y divide-line p-0">
      {items.map((item) => (
        <PluginRow key={item.id} context={context} item={item} metaLabel={metaLabel} onChange={onChange} />
      ))}
    </ul>
  );
}

function PluginsDirectory({ context, props }: UiReactComponentProps<UiPluginDirectoryProps>): ReactElement | null {
  const input = props;
  if (!input?.groups || !input.onChange) return null;
  const onChange = input.onChange;
  const Card = context.component("ui.card");
  const groups = input.groups.filter((group) => group.items.length > 0);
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
            {input.metaLabel ? (
              <div className={HEAD_GRID}>
                <span className="col-start-3 justify-self-end">{input.metaLabel}</span>
              </div>
            ) : null}
            <DirectoryRows context={context} items={group.items} metaLabel={input.metaLabel} onChange={onChange} />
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
