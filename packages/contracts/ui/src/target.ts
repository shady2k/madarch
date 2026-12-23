import type { ObjectRef } from "@madarch/contract-object";

export type UiTarget =
  | { readonly kind: "page"; readonly pageId: string; readonly view?: string }
  | { readonly kind: "object"; readonly ref: ObjectRef; readonly view?: string };

export interface UiActiveTab {
  readonly key: string;
  readonly target: UiTarget;
  readonly href: string;
  readonly title: string;
}

export interface UiTabState {
  readonly view?: string;
  readonly search?: string;
  readonly scrollTop?: number;
  readonly filters?: Readonly<Record<string, string>>;
}
