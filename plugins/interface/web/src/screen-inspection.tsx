import { cloneElement, isValidElement } from "react";
import { safeInspectionProps } from "./inspection-props.ts";

export function screenInspectionEnabled(): boolean {
  if (typeof location === "undefined") return false;
  return location.hostname === "127.0.0.1" && new URLSearchParams(location.search).get("doop-screen") === "1";
}

export function screenComponent(id: string): boolean {
  return id.startsWith("ui.") && screenInspectionEnabled();
}

export function screenAttributes(id: string, props: Record<string, unknown>) {
  return {
    "data-ui-component": id,
    "data-ui-props": safeInspectionProps(props),
  };
}

function slotValue(name: string, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((child: unknown) => slotValue(name, child));
  if (!isValidElement<Record<string, unknown>>(value)) return value;
  if (typeof value.type === "string") return cloneElement(value, { "data-ui-slot": name });
  return (
    <span key={value.key} style={{ display: "contents" }} data-ui-slot={name}>
      {value}
    </span>
  );
}

export function markScreenSlots(props: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(props).map(([name, value]) => [name, slotValue(name, value)]));
}
