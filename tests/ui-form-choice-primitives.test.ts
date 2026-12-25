import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  UiCheckboxProps,
  UiChoiceCardProps,
  UiRadioGroupOption,
  UiRadioGroupProps,
  UiSegmentedChoiceOption,
  UiSegmentedChoiceProps,
  UiToggleProps,
} from "../packages/contracts/ui/src/index.ts";
import CheckboxPlugin from "../plugins/ui/checkbox/src/browser.tsx";
import ChoiceCardPlugin from "../plugins/ui/choice-card/src/browser.tsx";
import RadioGroupPlugin from "../plugins/ui/radio-group/src/browser.tsx";
import SegmentedChoicePlugin from "../plugins/ui/segmented-choice/src/browser.tsx";
import TogglePlugin from "../plugins/ui/toggle/src/browser.tsx";
import { render, SharedReact } from "./ui-form-primitives-harness.ts";

void test("ui.checkbox toggles, supports indeterminate state and renders kit marks", async () => {
  const changes: Array<boolean | "indeterminate"> = [];
  const view = await render(CheckboxPlugin, {
    "data-testid": "checkbox-test",
    disabled: false,
    onCheckedChange: (next: boolean | "indeterminate") => changes.push(next),
  } satisfies UiCheckboxProps);
  try {
    const box = view.host.querySelector<HTMLButtonElement>("[data-testid=checkbox-test]");
    assert.ok(box);
    assert.equal(box.getAttribute("role"), "checkbox");
    assert.equal(box.getAttribute("data-state"), "unchecked");
    assert.equal(view.host.querySelectorAll(".ui-checkbox-mark").length, 0);
    await view.click(box);
    assert.equal(box.getAttribute("data-state"), "checked");
    assert.equal(view.host.querySelectorAll(".ui-checkbox-mark").length, 2);
    assert.deepEqual(changes, [true]);
  } finally {
    await view.cleanup();
  }
  const indeterminate = await render(CheckboxPlugin, {
    checked: "indeterminate",
    "aria-label": "Partial",
  } satisfies UiCheckboxProps);
  try {
    const box = indeterminate.host.querySelector("[role=checkbox]");
    assert.equal(box?.getAttribute("data-state"), "indeterminate");
    assert.equal(
      indeterminate.host.querySelector(".ui-checkbox-indicator")?.getAttribute("data-state"),
      "indeterminate",
    );
  } finally {
    await indeterminate.cleanup();
  }
});

void test("ui.toggle exposes pressed state and reports changes", async () => {
  const changes: boolean[] = [];
  const view = await render(TogglePlugin, {
    children: "Bold",
    "data-testid": "toggle-test",
    onPressedChange: (pressed: boolean) => changes.push(pressed),
  } satisfies UiToggleProps);
  try {
    const toggle = view.host.querySelector<HTMLButtonElement>("[data-testid=toggle-test]");
    assert.ok(toggle);
    assert.equal(toggle.getAttribute("aria-pressed"), "false");
    assert.match(toggle.className, /ui-toggle/);
    await view.click(toggle);
    assert.equal(toggle.getAttribute("aria-pressed"), "true");
    assert.equal(toggle.getAttribute("data-state"), "on");
    assert.deepEqual(changes, [true]);
  } finally {
    await view.cleanup();
  }
});

void test("ui.choice-card uses kit label, description and checked-child highlight", async () => {
  const view = await render(ChoiceCardPlugin, {
    htmlFor: "choice-a",
    description: "Primary option",
    "data-testid": "choice-card",
    children: SharedReact.createElement("input", { id: "choice-a", type: "radio", readOnly: true, checked: true }),
  } satisfies UiChoiceCardProps);
  try {
    const label = view.host.querySelector<HTMLLabelElement>("[data-testid=choice-card]");
    assert.ok(label);
    assert.equal(label.tagName, "LABEL");
    assert.match(label.className, /ui-choice-card/);
    assert.equal(label.getAttribute("for"), "choice-a");
    assert.match(label.querySelector(".ui-choice-description")?.textContent ?? "", /Primary option/);
    assert.ok(label.querySelector("input[type=radio]"));
  } finally {
    await view.cleanup();
  }
});

void test("ui.radio-group renders always-visible indicator shells and selects options", async () => {
  const selected: string[] = [];
  const options: UiRadioGroupOption[] = [
    { value: "a", label: "Alpha", description: "First", testId: "radio-a" },
    { value: "b", label: "Beta", disabled: true, testId: "radio-b" },
  ];
  const view = await render(RadioGroupPlugin, {
    options,
    "aria-label": "Mode",
    onValueChange: (value: string) => selected.push(value),
  } satisfies UiRadioGroupProps);
  try {
    const group = view.host.querySelector("[role=radiogroup]");
    assert.ok(group);
    assert.equal(view.host.querySelectorAll(".ui-radio-indicator").length, 2);
    assert.equal(view.host.querySelectorAll(".ui-radio-dot").length, 0);
    assert.equal(view.host.querySelector("[data-testid=radio-b]")?.hasAttribute("disabled"), true);
    await view.click(view.host.querySelector("[data-testid=radio-a]"));
    assert.deepEqual(selected, ["a"]);
    const radio = view.host.querySelector("[data-testid=radio-a]");
    assert.equal(radio?.getAttribute("aria-checked"), "true");
    assert.equal(view.host.querySelectorAll(".ui-radio-dot").length, 1);
  } finally {
    await view.cleanup();
  }
});

void test("ui.segmented-choice changes single value and keeps active choice on repeat click", async () => {
  const changes: string[] = [];
  const options: UiSegmentedChoiceOption[] = [
    { value: "list", label: "List" },
    { value: "grid", label: "Grid" },
    { value: "off", label: "Off", disabled: true },
  ];
  const view = await render(SegmentedChoicePlugin, {
    label: "View",
    value: "list",
    testId: "seg-choice",
    options,
    onChange: (value: string) => changes.push(value),
  } satisfies UiSegmentedChoiceProps);
  try {
    const group = view.host.querySelector("[role=radiogroup]");
    assert.ok(group);
    await view.click(view.host.querySelector("[data-testid=seg-choice-list]"));
    assert.deepEqual(changes, []);
    assert.equal(view.host.querySelector("[data-testid=seg-choice-off]")?.hasAttribute("disabled"), true);
    await view.click(view.host.querySelector("[data-testid=seg-choice-grid]"));
    assert.deepEqual(changes, ["grid"]);
  } finally {
    await view.cleanup();
  }
});
