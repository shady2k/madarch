import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { CollectionPresentation, OperationDescriptor } from "@madarch/contract-operations";

export { alert, element, link, mount, record, route, text } from "./dom.ts";

type Invoke = (operation: string, input: unknown, signal: AbortSignal) => Promise<unknown>;
export type Renderer = (format: string, source: string) => HTMLElement;
export interface HomePage {
  readonly operations: readonly OperationDescriptor[];
  readonly invoke: Invoke;
  readonly signal: AbortSignal;
  readonly renderBlock: Renderer;
}
export interface CollectionPage {
  readonly operation: string;
  readonly metadata: CollectionPresentation;
  readonly invoke: Invoke;
  readonly signal: AbortSignal;
}
export interface ObjectPage extends CollectionPage {
  readonly id: string;
  readonly renderBlock: Renderer;
  readonly relations?: UiSlots["relations"];
}
export interface RelationPanel {
  readonly outgoing: unknown;
  readonly incoming: unknown;
}
/** An authorized edge endpoint. collection is the target list operation name. */
export interface RelationReference {
  readonly id: string;
  readonly collection?: string;
  readonly label?: string;
  readonly relation?: string;
}
export interface UiSlots {
  readonly home: (page: HomePage) => HTMLElement | Promise<HTMLElement>;
  readonly navigation: (operations: readonly OperationDescriptor[]) => HTMLElement;
  readonly tabs: UiSlots["navigation"];
  readonly collection: (page: CollectionPage) => Promise<HTMLElement>;
  readonly object: (page: ObjectPage) => Promise<HTMLElement>;
  readonly relations: (panel: RelationPanel) => HTMLElement;
  readonly "renderer.v1": (format: string, source: string, renderBlock: Renderer) => HTMLElement;
}
type UiSlot = keyof UiSlots;
export type UiModule = {
  [K in UiSlot]: { readonly slot: K; readonly entry: string } & (K extends "renderer.v1"
    ? { readonly formats: readonly string[] }
    : object);
}[UiSlot];
export type UiToken = ServiceToken<UiModule>;
export type UiContribution = { readonly slot: UiSlot; readonly url: string; readonly formats?: readonly string[] };

export function uiPlugin(token: UiToken, module: UiModule): Plugin {
  return {
    manifest: { id: token.name, requires: [], provides: [token.name] },
    setup(context) {
      context.provide(token, module);
    },
  };
}
