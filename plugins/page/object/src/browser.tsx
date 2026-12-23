import { useMemo, type ReactElement } from "react";
import type { ObjectLayout, Region } from "@madarch/contract-object";
import {
  resolveObjectBinding,
  type JsonValue,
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
import { t } from "./messages.ts";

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
  return (
    <Alert variant="warning" title={t("object")}>
      {binding?.detail.operation ?? t("notFound")}
    </Alert>
  );
}
