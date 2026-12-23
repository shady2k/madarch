import { fillTarget, hashHref, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export function FirstRun({ context }: { readonly context: UiComponentContext }) {
  const Card = context.component("ui.card");
  const Button = context.component<UiButtonProps>("ui.button");
  const catalog = context.pages?.find((page) => page.pageId === "catalog")?.href ?? hashHref("catalog");
  const setup = fillTarget(context) ?? context.pages?.find((page) => page.pageId === "sources")?.href;
  return (
    <Card
      title={t("start-title")}
      description={t("start-description")}
      ordered
      items={[{ label: t("start-step-types") }, { label: t("start-step-method") }, { label: t("start-step-first") }]}
      actions={
        <>
          <Button href={catalog}>{t("start-catalog")}</Button>
          {setup ? (
            <Button href={setup} variant="outline">
              {t("start-fill")}
            </Button>
          ) : null}
        </>
      }
    />
  );
}
