import type { UiCollectionBinding } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { translate, type OpDesc, type Presentation } from "./presentation.ts";

export interface CatalogBindings {
  readonly presentation?: Presentation;
  readonly collections?: Readonly<Record<string, UiCollectionBinding>>;
  readonly areas?: readonly {
    readonly id: string;
    readonly sections: Readonly<Record<string, readonly string[]>>;
  }[];
}

export function placement(op: Pick<OpDesc, "name" | "collection">, config: CatalogBindings) {
  const areas = config.areas ?? [];
  for (const [areaOrder, area] of areas.entries()) {
    for (const [section, operations] of Object.entries(area.sections)) {
      if (!operations.includes(op.name)) continue;
      return {
        areaId: area.id,
        areaOrder,
        areaLabel: translate(config.presentation, `catalog-area-${area.id}`, area.id),
        section: translate(config.presentation, `catalog-section-${section}`, section),
      };
    }
  }
  const space = op.collection?.space.trim();
  if (!areas.length && space) return { areaId: `space:${space}`, areaOrder: 0, areaLabel: space, section: "" };
  return { areaId: "other", areaOrder: areas.length, areaLabel: t("area-other"), section: "" };
}

export function navigation(op: OpDesc, config: CatalogBindings) {
  const pageId = config.collections?.[op.name]?.navigation?.pageId;
  return {
    ...(pageId ? { pageId } : {}),
    openLabel: translate(config.presentation, `catalog-open-${pageId ?? ""}`, t("open-records")),
  };
}
