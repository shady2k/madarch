import { record, type UiComponentContext, type UiSearchProps } from "@madarch/contract-ui";

type Bindings = NonNullable<UiSearchProps["collections"]>;
function readGroup(raw: object | undefined) {
  const group = record(raw);
  if (!group || typeof group.key !== "string" || typeof group.labelKey !== "string") return;
  return { key: group.key, labelKey: group.labelKey };
}

function binding(
  value: object | undefined,
  pages: NonNullable<UiComponentContext["pages"]>,
): Bindings[string] | undefined {
  const nav = record(record(value)?.navigation);
  if (!nav) return;
  const searchGroup = readGroup(record(nav.searchGroup));
  if (!searchGroup) return;
  const { pageId } = nav;
  if (pageId === undefined) return { navigation: { searchGroup } };
  if (typeof pageId === "string" && pages.some((p) => p.pageId === pageId))
    return { navigation: { pageId, searchGroup } };
  return undefined;
}

function declarations(pages: NonNullable<UiComponentContext["pages"]>) {
  return pages
    .flatMap((p) => p.page.nodes)
    .flatMap(({ props }) => {
      const entries = record(props?.collections);
      return entries ? [{ entries, glossary: props?.glossaryOperation }] : [];
    });
}

export function searchProps({
  pages = [],
  operations,
}: Pick<UiComponentContext, "pages" | "operations">): UiSearchProps {
  const collections: Record<string, Bindings[string]> = {};
  let glossaryOperation: string | undefined;
  const available = operations.filter((op) => op.collection);
  for (const { entries, glossary } of declarations(pages)) {
    for (const { name } of available) {
      const config = binding(record(entries[name]), pages);
      if (!config) continue;
      if (Object.hasOwn(collections, name)) throw new Error("Duplicate collection binding: " + name);
      collections[name] = config;
      if (glossary === name) glossaryOperation = name;
    }
  }
  return { collections, ...(glossaryOperation ? { glossaryOperation } : {}) };
}
