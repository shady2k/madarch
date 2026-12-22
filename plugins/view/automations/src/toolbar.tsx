import type { UiButtonProps, UiComponentContext, UiComponentType, UiInputProps } from "@madarch/contract-ui";
import type { Page } from "./model.ts";
import { t } from "./messages.ts";

function RunFilter({ Button, page }: { readonly Button: UiComponentType<UiButtonProps>; readonly page: Page }) {
  return (
    <div className="ml-auto">
      <Button
        variant="outline"
        size="sm"
        aria-pressed={page.filter}
        onClick={() => {
          page.setFilter(!page.filter);
        }}
      >
        {page.filter ? (page.tab === "rules" ? t("enabled") : t("running")) : t("filter")}
      </Button>
    </div>
  );
}

export function Toolbar({
  context,
  page,
  shown,
  total,
}: {
  readonly context: UiComponentContext;
  readonly page: Page;
  readonly shown: number;
  readonly total: number;
}) {
  const Input = context.component<UiInputProps>("ui.input");
  const Button = context.component<UiButtonProps>("ui.button");
  const label = page.tab === "rules" ? t("find-rule") : t("find-run");
  return (
    <div className="my-4 flex flex-wrap items-center gap-2">
      <div className="min-w-0 max-w-md flex-1">
        <Input
          type="search"
          aria-label={label}
          placeholder={label}
          value={page.query}
          onChange={({ target }) => {
            page.setQuery(target.value);
          }}
        />
      </div>
      <span className="shrink-0 whitespace-nowrap text-small text-secondary tabular-nums">
        {t("count", { shown: String(shown), total: String(total) })}
      </span>
      <RunFilter Button={Button} page={page} />
    </div>
  );
}
