import type { UiContribution, UiSlots } from "@madarch/contract-ui";
import type { RendererContribution } from "./render-block.ts";

export type BrowserContribution =
  | Extract<UiContribution, { slot: "object-extension" }>
  | RendererContribution
  | (UiContribution & { readonly slot: "component"; readonly render: UiSlots["component"] })
  | (UiContribution & { readonly slot: "page"; readonly render?: UiSlots["page"] })
  | (UiContribution & { readonly slot: "theme"; readonly render?: UiSlots["theme"] });
