import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiCollectionToolsProps,
  type UiComponentContext,
  type UiInputProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const DEFAULT_INPUT_CLASS = "w-full min-w-0 min-[741px]:max-w-[460px] min-[741px]:flex-1";

function SearchField({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiCollectionToolsProps;
}): ReactElement | null {
  if (!raw.onSearch) return null;
  const Input = context.component<UiInputProps>("ui.input");
  const search = raw.onSearch;
  return (
    <Input
      type="search"
      {...(raw.searchLabel ? { "aria-label": raw.searchLabel } : {})}
      {...(raw.searchPlaceholder ? { placeholder: raw.searchPlaceholder } : {})}
      value={raw.search ?? ""}
      className={cn(DEFAULT_INPUT_CLASS, raw.inputClassName)}
      {...(raw.searchTestId ? { "data-testid": raw.searchTestId } : {})}
      onChange={(event) => {
        search(event.target.value);
      }}
    />
  );
}

export default function CollectionTools({
  context,
  props,
}: UiReactComponentProps<UiCollectionToolsProps>): ReactElement {
  const raw = (props ?? context.props) as UiCollectionToolsProps;
  const testId = raw.testId ?? raw["data-testid"] ?? "collection-tools";
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-2.5", raw.className)} data-testid={testId}>
      <SearchField context={context} raw={raw} />
      {raw.filters as ReactNode}
      {raw.actions as ReactNode}
      {raw.message as ReactNode}
      {raw.children as ReactNode}
    </div>
  );
}
