import type { ReactElement } from "react";
import {
  fillTarget,
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { goHash } from "./hash.ts";
import { t } from "./messages.ts";

function withQuery(href: string, source: string): string {
  const query = new URLSearchParams({ onboarding: "1", source }).toString();
  return href.includes("?") ? `${href}&${query}` : `${href}?${query}`;
}

function offerTarget(context: UiComponentContext, sourceId: string): string | undefined {
  const href = fillTarget(context);
  return href && sourceId ? withQuery(href, sourceId) : undefined;
}

function OfferActions({
  context,
  target,
}: {
  readonly context: UiComponentContext;
  readonly target: string | undefined;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      <Button
        type="button"
        disabled={!target}
        disabledReason={t("fill-unavailable")}
        onClick={() => {
          if (target) goHash(target);
        }}
      >
        {t("fill-now")}
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          goHash(hashHref());
        }}
      >
        {t("fill-later")}
      </Button>
    </>
  );
}

export function FillOffer({
  context,
  sourceId,
  sourceName,
}: {
  readonly context: UiComponentContext;
  readonly sourceId: string;
  readonly sourceName: string;
}): ReactElement {
  const [PageHeader, Card] = [context.component<UiPageHeaderProps>("ui.page-header"), context.component("ui.card")];
  const target = offerTarget(context, sourceId);
  return (
    <>
      <PageHeader
        title={t("connected-title")}
        {...(sourceName ? { description: t("connected-source", { name: sourceName }) } : {})}
      />
      <Card description={t("connected-question")} actions={<OfferActions context={context} target={target} />} />
    </>
  );
}
