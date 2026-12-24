import type { CdpPage } from "./ui-browser-cdp.test.ts";

export type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
export type ActionMetrics = Rect & {
  text: string;
  type: string;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
};
export type FieldMetrics = {
  rect: Rect;
  labelText: string;
  label: Rect;
  control: Rect;
  labelFits: boolean;
  hint: string | null;
  hintRect: Rect | null;
  hintFits: boolean;
};
export type FormMetrics = {
  form: Rect;
  layout: Rect;
  actions: Rect;
  actionStyle: { direction: string; gap: string };
  actionsMeasures: ActionMetrics[];
  fields: FieldMetrics[];
  trigger: Rect;
  triggerWhiteSpace: string;
  triggerScrollHeight: number;
  triggerLabel: string;
  input: Rect;
  inputId: string;
  inputLabelFor: string | null;
  inputPlaceholder: string;
  inputHint: string | null;
  inputDescribedBy: string;
  overflow: boolean;
};

export async function openConnectForm(page: CdpPage, url: string): Promise<void> {
  await page.navigate(url);
  await page.waitFor(
    "document.readyState === 'complete' && location.origin === " + JSON.stringify(new URL(url).origin),
  );
  await page.evalJs('localStorage.setItem("madarch.language", "ru")');
  await page.navigate(url);
  await page.waitFor(
    "document.readyState === 'complete' && location.origin === " + JSON.stringify(new URL(url).origin),
  );
  await page.navigate(url + "/#sources/connect");
  await page.waitFor(`Boolean(document.querySelector("main form.ui-form"))`);
  await page.waitFor(
    `Boolean(document.querySelector("main form input")) && !document.querySelector("main form .ui-choice-menu-trigger")?.disabled`,
  );
}

export function inside(inner: Rect, outer: Rect): boolean {
  return (
    inner.left >= outer.left - 1 &&
    inner.right <= outer.right + 1 &&
    inner.top >= outer.top - 1 &&
    inner.bottom <= outer.bottom + 1
  );
}

export function overlaps(a: Rect, b: Rect): boolean {
  return !(
    a.right <= b.left + 0.01 ||
    b.right <= a.left + 0.01 ||
    a.bottom <= b.top + 0.01 ||
    b.bottom <= a.top + 0.01
  );
}

const READ_METRICS_SCRIPT = `(() => {
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const form = document.querySelector("main form.ui-form");
  const layout = form.querySelector(".ui-form-layout");
  const actions = form.querySelector(".ui-form-actions");
  const buttons = [...actions.querySelectorAll("button")];
  const fields = [...layout.querySelectorAll(".ui-form-field")].flatMap((field) => {
    if (field.parentElement && field.parentElement.closest(".ui-form-field")) return [];
    const label = field.querySelector("label");
    const control = field.querySelector("input, .ui-choice-menu-trigger");
    const hint = [...field.querySelectorAll("p")].find((p) => !p.hasAttribute("role")) ?? null;
    if (!label || !control) return [];
    return [{
      rect: rect(field),
      labelText: (label.textContent || "").trim(),
      label: rect(label),
      control: rect(control),
      labelFits: label.scrollWidth <= label.clientWidth + 1,
      hint: hint ? (hint.textContent || "").trim() : null,
      hintRect: hint ? rect(hint) : null,
      hintFits: hint ? hint.scrollWidth <= hint.clientWidth + 1 : true,
    }];
  });
  const trigger = document.querySelector("main form .ui-choice-menu-trigger");
  const input = document.querySelector("main form .ui-form-field input");
  const labelFor = input.id ? document.querySelector('main form label[for="' + CSS.escape(input.id) + '"]') : null;
  const hint = [...document.querySelectorAll("main form .ui-form-field p")].find((p) => !p.hasAttribute("role"));
  const style = getComputedStyle(actions);
  return {
    form: rect(form),
    layout: rect(layout),
    actions: rect(actions),
    actionStyle: { direction: style.flexDirection, gap: style.gap },
    actionsMeasures: buttons.map((button) => ({
      ...rect(button),
      text: (button.textContent || "").trim(),
      type: button.getAttribute("type") || "",
      scrollWidth: button.scrollWidth,
      clientWidth: button.clientWidth,
      scrollHeight: button.scrollHeight,
      clientHeight: button.clientHeight,
    })),
    fields,
    trigger: rect(trigger),
    triggerWhiteSpace: getComputedStyle(trigger).whiteSpace,
    triggerScrollHeight: trigger.scrollHeight,
    triggerLabel: trigger.getAttribute("aria-label") || "",
    input: rect(input),
    inputId: input.id,
    inputLabelFor: labelFor ? (labelFor.textContent || "").trim() : null,
    inputPlaceholder: input.getAttribute("placeholder") || "",
    inputHint: hint ? (hint.textContent || "").trim() : null,
    inputDescribedBy: input.getAttribute("aria-describedby") || "",
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
  };
})()`;

export async function readMetrics(page: CdpPage): Promise<FormMetrics> {
  return page.evalJs<FormMetrics>(READ_METRICS_SCRIPT);
}
