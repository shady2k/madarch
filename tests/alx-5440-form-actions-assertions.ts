import assert from "node:assert/strict";
import type { CdpPage } from "./ui-browser-cdp.test.ts";
import { inside, overlaps, readMetrics } from "./alx-5440-form-actions-metrics.ts";
import type { ActionMetrics, FieldMetrics, FormMetrics } from "./alx-5440-form-actions-metrics.ts";

function assertField(field: FieldMetrics, m: FormMetrics): void {
  assert.ok(field.labelFits, `field label fits: ${field.labelText}`);
  assert.ok(field.hintFits, `field hint fits: ${field.hint ?? ""}`);
  assert.ok(field.label.bottom <= field.control.top + 0.5, `label sits above control: ${field.labelText}`);
  assert.ok(
    field.control.bottom <= (field.hintRect?.top ?? Infinity) + 0.5,
    `control sits above hint: ${field.labelText}`,
  );
  assert.ok(inside(field.rect, m.layout), `field stays within FormLayout: ${field.labelText}`);
}

function assertFieldGaps(fields: readonly FieldMetrics[]): void {
  for (let i = 0; i + 1 < fields.length; i += 1) {
    const first = fields[i];
    const next = fields[i + 1];
    assert.ok(first);
    assert.ok(next);
    const gap = next.rect.top - first.rect.bottom;
    assert.ok(gap >= 15.9, `FormLayout keeps 16px between fields, got ${String(gap)}`);
  }
}

function assertActions(m: FormMetrics, primary: ActionMetrics, secondary: ActionMetrics): void {
  assert.ok(m.actions.top >= Math.max(...m.fields.map((f) => f.rect.bottom)) + 7.9, "actions follow fields");
  for (const button of m.actionsMeasures) {
    assert.ok(inside(button, m.form), `action "${button.text}" stays inside form`);
    assert.ok(button.scrollWidth <= button.clientWidth + 1, `action label not clipped: ${button.text}`);
    assert.ok(button.scrollHeight <= button.clientHeight + 1, `action label not clipped vertically: ${button.text}`);
  }
  assert.equal(primary.type, "submit");
  assert.match(primary.text, /Подключить источник/);
  assert.match(secondary.text, /Отмена/);
}

function assertWide(m: FormMetrics, primary: ActionMetrics, secondary: ActionMetrics): void {
  assert.equal(m.actionStyle.direction, "row-reverse");
  assert.ok(Math.abs(primary.top - secondary.top) <= 1, "wide actions share one row");
  const sorted = [...m.actionsMeasures].sort((a, b) => a.left - b.left);
  const left = sorted[0];
  const right = sorted[1];
  assert.ok(left);
  assert.ok(right);
  assert.ok(right.left - left.right >= 7.9, `wide FormActions gap >= 8px, got ${String(right.left - left.right)}`);
  assert.equal(left.text, "Отмена");
  assert.equal(right.text, "Подключить источник");
  assert.ok(primary.left > secondary.left, "wide primary action stays on the right");
  assert.ok(!overlaps(primary, secondary), "wide action labels do not overlap");
  assert.ok(primary.width < m.actions.width && secondary.width < m.actions.width, "wide actions hug labels");
}

function assertNarrow(m: FormMetrics, primary: ActionMetrics, secondary: ActionMetrics): void {
  assert.equal(m.actionStyle.direction, "column");
  assert.ok(primary.top < secondary.top, "narrow primary action stays on top");
  const gap = secondary.top - primary.bottom;
  assert.ok(gap >= 7.9, `narrow FormActions gap >= 8px, got ${String(gap)}`);
  assert.ok(Math.abs(primary.width - m.actions.width) <= 1, "narrow primary fills form width");
  assert.ok(Math.abs(secondary.width - m.actions.width) <= 1, "narrow secondary fills form width");
  assert.ok(!overlaps(primary, secondary), "narrow action labels do not overlap");
  for (const field of m.fields) {
    assert.ok(Math.abs(field.rect.width - m.layout.width) <= 1, `narrow fields one column: ${field.labelText}`);
  }
}

function assertTrigger(m: FormMetrics): void {
  assert.equal(m.triggerWhiteSpace, "nowrap", "closed ChoiceMenu trigger stays single-line");
  assert.ok(Math.abs(m.trigger.height - 32) <= 0.5, `closed trigger is 32px tall, got ${String(m.trigger.height)}`);
  assert.ok(m.triggerScrollHeight <= 33, `closed trigger does not wrap (${String(m.triggerScrollHeight)}px)`);
  assert.match(m.triggerLabel, /Тип источника:/);
}

export async function assertFormLayout(page: CdpPage, width: number, height: number): Promise<void> {
  await page.setViewport(width, height);
  await page.waitFor(`document.documentElement.scrollWidth <= innerWidth + 1`);
  const m = await readMetrics(page);
  assert.equal(m.overflow, false, `no horizontal overflow at ${String(width)}x${String(height)}`);
  assert.ok(m.fields.length >= 2, "connect form renders FormField children");
  assert.equal(m.actionsMeasures.length, 2, "connect form renders two FormActions buttons");
  assertTrigger(m);
  const locationField = m.fields.find((f) => f.labelText !== "Тип источника");
  assert.ok(locationField, "location FormField is present");
  assert.equal(m.inputLabelFor, locationField.labelText, "FormField label points at the control");
  assert.ok(m.inputPlaceholder.length > 0, "FormField supplies the input placeholder");
  assert.ok(m.inputHint && m.inputHint.length > 0, "FormField supplies the persistent hint");
  for (const field of m.fields) assertField(field, m);
  assertFieldGaps(m.fields);
  const primary = m.actionsMeasures[0];
  const secondary = m.actionsMeasures[1];
  assert.ok(primary);
  assert.ok(secondary);
  assertActions(m, primary, secondary);
  if (width === 1440) assertWide(m, primary, secondary);
  else assertNarrow(m, primary, secondary);
}

const TRIGGER = `document.querySelector("main form .ui-choice-menu-trigger")`;
const INPUT = `document.querySelector("main form .ui-form-field input")`;
const SUBMIT = `document.querySelector("main form button[type='submit']")`;
const CANCEL = `[...document.querySelectorAll("main form .ui-form-actions button")].find((b) => b.type === "button")`;

type Validation = {
  error: string;
  role: string;
  describedBy: string;
  hintId: string;
  errorId: string;
  hintText: string;
};
const VALIDATION_SCRIPT = `(() => {
  const field = ${INPUT}.closest(".ui-form-field");
  const error = field.querySelector('[role="alert"]');
  const hint = [...field.querySelectorAll("p")].find((p) => !p.hasAttribute("role"));
  return {
    error: error?.textContent?.trim() || "",
    role: error?.getAttribute("role") || "",
    describedBy: ${INPUT}.getAttribute("aria-describedby") || "",
    hintId: hint?.id || "",
    errorId: error?.id || "",
    hintText: hint?.textContent?.trim() || "",
  };
})()`;

async function tabOrder(page: CdpPage): Promise<string[]> {
  await page.evalJs(`${TRIGGER}.focus()`);
  await page.waitFor(`${TRIGGER} === document.activeElement`);
  const order: string[] = [];
  const script = `(() => {
    const el = document.activeElement;
    if (el === ${INPUT}) return "input";
    if (el === ${SUBMIT}) return "submit";
    if (el === ${CANCEL}) return "cancel";
    return el ? el.tagName + ":" + (el.textContent || "").trim() : "none";
  })()`;
  const hasPicker = await page.evalJs<boolean>(`Boolean(document.querySelector('main form .ui-form-field button'))`);
  const steps = hasPicker ? [0, 1, 2, 3] : [0, 1, 2];
  for (const _step of steps) {
    void _step;
    await page.pressKey("Tab");
    await page.waitFor("Boolean(document.activeElement)");
    order.push(await page.evalJs<string>(script));
  }
  return order.filter((item) => item !== "BUTTON:Выбрать папку…");
}

function assertValidation(v: Validation): void {
  assert.equal(v.role, "alert");
  assert.match(v.error, /Введите путь или адрес/);
  assert.match(v.hintText, /абсолютный путь на сервере|Git-репозитория/);
  assert.ok(v.hintId && v.errorId);
  const ids = v.describedBy.split(/\s+/);
  assert.ok(ids.includes(v.hintId), "hint id is referenced");
  assert.ok(ids.includes(v.errorId), "error id is referenced");
}

export async function assertFocusAndValidation(page: CdpPage): Promise<void> {
  assert.deepEqual(await tabOrder(page), ["input", "submit", "cancel"], "single Tab order: fields then actions");
  await page.evalJs(`(${SUBMIT}).click()`);
  await page.waitFor(`${INPUT}.getAttribute("aria-invalid") === "true"`);
  await page.waitFor(`document.activeElement === ${INPUT}`);
  assertValidation(await page.evalJs<Validation>(VALIDATION_SCRIPT));
  await page.evalJs(`(() => {
    const el = ${INPUT};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "/tmp/example");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await page.waitFor(`!${INPUT}.hasAttribute("aria-invalid") && !document.querySelector("main form [role='alert']")`);
}
