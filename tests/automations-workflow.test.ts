import assert from "node:assert/strict";
import { installLocalization, localization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import { test } from "node:test";
import {
  flush,
  makeContext,
  makeRule,
  mountAutomations,
  repliesInvoke,
  clickButton,
  setInputValue,
  setSelectValue,
} from "./automations-workflow-harness.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { SharedReact } from "./ui-platform-widgets.ts";
const wait = async (ms: number) => {
  await SharedReact.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

const buttonsMatching = (host: HTMLElement, pattern: RegExp) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].filter((button) => pattern.test(button.textContent.trim()));
void test("list rows localize operations, show manual state, and filter rules by operation", async () => {
