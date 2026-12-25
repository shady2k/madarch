import assert from "node:assert/strict";
import { test } from "node:test";
import { safeInspectionProps } from "../plugins/interface/web/src/inspection-props.ts";

void test("inspection exports only allowlisted primitive presentation props", () => {
  assert.deepEqual(
    JSON.parse(
      safeInspectionProps({
        title: "private record",
        value: "private value",
        children: "private description",
        copyValue: "private card",
        fieldName: "private schema",
        label: "private label",
        href: "/private",
        data: { disabled: true },
        variant: "private variant",
        size: "sm",
        disabled: true,
        readOnly: { private: true },
      }),
    ),
    { disabled: true, size: "sm" },
  );
});
