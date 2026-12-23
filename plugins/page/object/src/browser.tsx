import { useMemo, type ReactElement } from "react";
import { isJsonValue, type ObjectLayout, type Region } from "@madarch/contract-object";
import {
  resolveObjectBinding,
  selectLayout,
  validateLayout,
  type JsonValue,
  type LayoutAvailable,
  type LayoutNode,
  type ObjectRef,
  type UiAlertProps,
  type UiBodyItem,
  type UiLayout,
  type UiObjectBinding,
  type UiObjectModel,
  type UiObjectSchema,
  type UiReactComponentProps,
  type UiRelation,
} from "@madarch/contract-ui";
import type { ObjectEditActions } from "./edit-actions.tsx";
import { t } from "./messages.ts";
import { loadObjectModel, type LoadedObjectModel } from "./model.ts";
import { BodyRegion, FormatValue, PropertiesRegion, RelationsRegion, TitleRegion } from "./regions.tsx";

type ObjectPageContractTypes = {
  readonly ref: ObjectRef;
  readonly region: Region;
  readonly objectLayout: ObjectLayout;
  readonly node: LayoutNode;
  readonly value: JsonValue;
  readonly binding: UiObjectBinding;
  readonly schema: UiObjectSchema;
  readonly layout: UiLayout;
  readonly body: UiBodyItem;
  readonly relation: UiRelation;
  readonly model: UiObjectModel;
  readonly available: LayoutAvailable;
  readonly loaded: LoadedObjectModel;
  readonly editActions: ObjectEditActions;
};

const OBJECT_PAGE_HELPERS = {
  isJsonValue,
  loadObjectModel,
  selectLayout,
  validateLayout,
  BodyRegion,
  FormatValue,
  PropertiesRegion,
  RelationsRegion,
  TitleRegion,
};

export default function ObjectPage({ context }: UiReactComponentProps): ReactElement {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const target = context.activeTarget;
  const binding = useMemo(
    () => (target?.kind === "object" ? resolveObjectBinding(context.operations, target.ref.entityKind) : undefined),
    [context.operations, target],
  );
  const _contract: Partial<ObjectPageContractTypes> = binding ? { binding } : {};
  void _contract;
  void OBJECT_PAGE_HELPERS;
  return (
    <Alert variant="warning" title={t("object")}>
      {binding?.detail.operation ?? t("notFound")}
    </Alert>
  );
}
