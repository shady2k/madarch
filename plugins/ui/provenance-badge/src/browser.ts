import { element, type UiComponentContext, type UiComponentRender } from "@madarch/contract-ui";
import { UNKNOWN, extractProvenance, lookupGlossaryTerm, shortCommit } from "./provenance.ts";

function chip(className: string, label: string, value: string, title?: string): HTMLSpanElement {
  const node = element("span", `${label}: ${value}`, className);
  node.title = title ?? value;
  return node;
}

function attachTooltipToggle(trigger: HTMLButtonElement, tooltip: HTMLSpanElement, onOpen: () => void): void {
  const setOpen = (open: boolean) => {
    tooltip.hidden = !open;
    trigger.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) onOpen();
  };
  trigger.addEventListener("click", () => {
    setOpen(tooltip.hidden);
  });
  trigger.addEventListener("mouseenter", () => {
    setOpen(true);
  });
  trigger.addEventListener("mouseleave", () => {
    setOpen(false);
  });
  trigger.addEventListener("focus", () => {
    setOpen(true);
  });
  trigger.addEventListener("blur", () => {
    setOpen(false);
  });
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setOpen(false);
  });
}

function glossaryControl(
  ctx: UiComponentContext,
  term: string,
  initialDef?: string,
): { readonly trigger: HTMLButtonElement; readonly tooltip: HTMLSpanElement } {
  const tipId = `glossary-tip-${ctx.instanceId}`;
  const trigger = element("button", term, "ui-glossary-term");
  trigger.type = "button";
  trigger.setAttribute("aria-describedby", tipId);
  trigger.setAttribute("aria-expanded", "false");

  const tooltip = element("span", initialDef || UNKNOWN, "ui-glossary-tooltip");
  tooltip.id = tipId;
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;
  if (initialDef) trigger.title = initialDef;

  let loaded = Boolean(initialDef);
  const glossaryOp = typeof ctx.props?.glossaryOperation === "string" ? ctx.props.glossaryOperation : undefined;
  attachTooltipToggle(trigger, tooltip, () => {
    if (loaded || !glossaryOp) return;
    loaded = true;
    void lookupGlossaryTerm(ctx, term, glossaryOp).then((def) => {
      tooltip.textContent = def;
      trigger.title = def;
    });
  });
  return { trigger, tooltip };
}

const provenanceBadge: UiComponentRender = (ctx) => {
  const info = extractProvenance(ctx);
  const badge = element("span", undefined, "ui-provenance-badge");
  badge.dataset.freshness = info.freshness;
  badge.dataset.commit = info.commit;
  badge.dataset.verifiedAt = info.verifiedAt;
  badge.append(
    chip("ui-provenance-chip", "Источник", info.source),
    chip("ui-provenance-chip", "Коммит", shortCommit(info.commit), info.commit),
    chip("ui-provenance-chip", "Проверено", info.verifiedAt),
  );
  if (info.term) {
    const { trigger, tooltip } = glossaryControl(ctx, info.term, info.definition);
    badge.append(trigger, tooltip);
  }
  return badge;
};

export default provenanceBadge;
