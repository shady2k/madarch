import { useMemo, useState, type ReactElement } from "react";
import { hashHref, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import {
  ChoiceMenu,
  ListItem,
  PlainList,
  SmallTitle,
  Stack,
  TextLink,
  type ChoiceMenuOption,
} from "@madarch/ui-primitives";

type Operations = UiComponentContext["operations"];

interface SpaceGroup {
  readonly space: string;
  readonly items: readonly { readonly name: string; readonly label: string }[];
}

function groupBySpace(operations: Operations): readonly SpaceGroup[] {
  const map = new Map<string, { name: string; label: string }[]>();
  for (const operation of operations) {
    const metadata = operation.collection;
    if (!metadata) continue;
    const list = map.get(metadata.space) ?? [];
    list.push({ name: operation.name, label: metadata.label });
    map.set(metadata.space, list);
  }
  return [...map.entries()].map(([space, items]) => ({ space, items }));
}

export default function SidebarNavigation({ context }: UiReactComponentProps): ReactElement {
  const groups = useMemo(() => groupBySpace(context.operations), [context.operations]);
  const [selectedSpace, setSelectedSpace] = useState("");
  const options: ChoiceMenuOption[] = [
    { value: "", label: "All spaces" },
    ...groups.map((g) => ({ value: g.space, label: g.space })),
  ];
  const visible = selectedSpace ? groups.filter((g) => g.space === selectedSpace) : groups;

  if (!groups.length) return <div className="ui-sidebar" />;
  return (
    <Stack gap={3} className="ui-sidebar">
      <ChoiceMenu
        label="Space"
        value={selectedSpace}
        options={options}
        onChange={setSelectedSpace}
        className="w-full"
      />
      {visible.map((group) => (
        <section key={group.space} data-space={group.space} className="space-y-1">
          <SmallTitle className="px-2 uppercase tracking-wide text-muted">{group.space}</SmallTitle>
          <PlainList>
            {group.items.map((item) => (
              <ListItem key={item.name}>
                <TextLink
                  href={hashHref("collection", item.name)}
                  className="block rounded-[var(--radius-row)] px-2 py-1 text-small no-underline hover:bg-[var(--surface-hover)]"
                >
                  {item.label}
                </TextLink>
              </ListItem>
            ))}
          </PlainList>
        </section>
      ))}
    </Stack>
  );
}
