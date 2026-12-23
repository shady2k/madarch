import { useRef, type ReactElement, type ReactNode } from "react";
import { messages } from "@madarch/contract-i18n";
import type {
  UiButtonProps,
  UiIconProps,
  UiPluginDirectoryItem,
  UiPluginDirectoryMode,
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

function RowTitle({ context, item }: Pick<RowProps, "context" | "item">): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const { label, href, aboutHref, onAbout, icon } = item;
  const trigger = useRef<HTMLButtonElement>(null);
  const about = t("about", { name: label });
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
      {aboutHref ? (
        <Button href={aboutHref} size="icon-sm" variant="ghost" aria-label={about} title={about} className="shrink-0">
          <Icon name="info" size={16} />
        </Button>
      ) : onAbout ? (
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
      ) : null}
    </div>
  );
}

function PluginRow({ context, item, onChange }: RowProps): ReactElement {
  const Switch = context.component<UiPluginSwitchProps>("ui.plugin-switch");
  const { id, label, description, state, dependenciesToEnable, dependents, retainsRecords } = item;
  return (
    <li
      data-testid={item.testId}
      className={
        state ? "grid min-w-0 gap-2 py-2.5 md:grid-cols-[minmax(0,1fr)_minmax(10rem,18rem)] md:gap-4" : "min-w-0 py-2.5"
      }
    >
      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3">
          <RowTitle context={context} item={item} />
          {item.meta as ReactNode}
        </div>
        {description ? <p className="m-0 text-small text-secondary [overflow-wrap:anywhere]">{description}</p> : null}
      </div>
      {state ? (
        <Switch
          state={state}
          {...(dependenciesToEnable ? { dependenciesToEnable } : {})}
          {...(dependents ? { dependents } : {})}
          {...(retainsRecords ? { retainsRecords } : {})}
          label={label}
          onChange={(enabled) => {
            onChange(id, enabled);
          }}
        />
      ) : null}
    </li>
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
      {groups.map((group) => (
        <Card
          key={group.id}
          {...(group.title ? { title: group.title } : {})}
          content={
            <ul className="m-0 list-none divide-y divide-line p-0">
              {group.items.map((item) => (
                <PluginRow key={item.id} context={context} item={item} onChange={onChange} />
              ))}
            </ul>
          }
        />
      ))}
    </div>
  );
}

const selectionMode: UiPluginDirectoryMode = "selection";
export default function PluginDirectory(props: UiReactComponentProps<UiPluginDirectoryProps>): ReactElement | null {
  return props.props?.mode === selectionMode ? <SelectionDirectory {...props} /> : <PluginsDirectory {...props} />;
}
