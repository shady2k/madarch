import type { UiComponentContext } from "@madarch/contract-ui";
import { cloneElement, isValidElement, type ReactNode } from "react";
import { safeInspectionProps } from "./inspection-props.ts";

export function screenInspectionEnabled(): boolean {
  if (typeof location === "undefined") return false;
  return location.hostname === "127.0.0.1" && new URLSearchParams(location.search).get("doop-screen") === "1";
}

export function screenComponent(id: string): boolean {
  return id.startsWith("ui.") && screenInspectionEnabled();
}

export function screenAttributes(id: string, props: object) {
  return {
    "data-ui-component": id,
    "data-ui-props": safeInspectionProps(props),
  };
}

type Slot<T> = T | readonly Slot<T>[];
const isArray = <T,>(value: Slot<T>): value is readonly Slot<T>[] => Array.isArray(value);

function slotValue<T>(name: string, value: Slot<T>): Slot<T | ReactNode> {
  if (isArray(value)) return value.map((child) => slotValue(name, child));
  if (!isValidElement<{ readonly "data-ui-slot"?: string }>(value)) return value;
  if (typeof value.type === "string") return cloneElement(value, { "data-ui-slot": name });
  return (
    <span key={value.key} style={{ display: "contents" }} data-ui-slot={name}>
      {value}
    </span>
  );
}

export function markScreenSlots(
  props: NonNullable<UiComponentContext["props"]>,
): NonNullable<UiComponentContext["props"]> {
  return Object.fromEntries(Object.entries(props).map(([name, value]) => [name, slotValue(name, value)]));
}
