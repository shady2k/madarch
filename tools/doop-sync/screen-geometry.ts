import type { Page } from "playwright-core";
import type { Box, BoxDelta, GeometryInvariant, Instance, Viewport, Violation } from "./screen-model.ts";

export const LAYOUT_TOLERANCE = 8;

type FlowDirection = "row" | "column" | "mixed";
type PairedBox = { index: number; before: Box; after: Box; componentId: string };
type DomBox = {
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  scrollWidth: number;
  clientWidth: number;
};

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function signed(value: number): string {
  return value >= 0 ? `+${String(value)}` : String(value);
}

export function boxDelta(expected: Box, actual: Box): BoxDelta {
  return {
    dx: round(actual.x - expected.x),
    dy: round(actual.y - expected.y),
    dw: round(actual.w - expected.w),
    dh: round(actual.h - expected.h),
  };
}

export function formatBoxDiff(expected: Box | null, actual: Box | null): string {
  if (!expected && !actual) return "both missing";
  if (!expected) return `expected null, actual ${JSON.stringify(actual)}`;
  if (!actual) return `expected ${JSON.stringify(expected)}, actual null (element hidden or missing)`;
  const d = boxDelta(expected, actual);
  return `dx=${signed(d.dx)} dy=${signed(d.dy)} dw=${signed(d.dw)} dh=${signed(d.dh)}`;
}

/** Cluster boxes by left-edge `x` within `tolerance` to estimate visual column count. */
export function inferColumnCount(boxes: readonly Box[], tolerance = LAYOUT_TOLERANCE): number {
  if (boxes.length === 0) return 0;
  const xs = boxes.map((box) => box.x).sort((a, b) => a - b);
  let columns = 1;
  let anchor = xs[0] ?? 0;
  for (let i = 1; i < xs.length; i++) {
    const x = xs[i] ?? 0;
    if (x - anchor > tolerance) {
      columns++;
      anchor = x;
    }
  }
  return columns;
}

/** Classify whether a list of boxes flows primarily as a single horizontal row or vertical column. */
export function inferDirection(boxes: readonly Box[], tolerance = LAYOUT_TOLERANCE): FlowDirection {
  if (boxes.length < 2) return "mixed";
  const ys = boxes.map((box) => box.y);
  const xs = boxes.map((box) => box.x);
  const ySpread = Math.max(...ys) - Math.min(...ys);
  const xSpread = Math.max(...xs) - Math.min(...xs);
  if (ySpread <= tolerance && xSpread > tolerance) return "row";
  if (inferColumnCount(boxes, tolerance) === 1 && ySpread > tolerance) return "column";
  return "mixed";
}

function checkOrderPair(
  beforeA: Box,
  beforeB: Box,
  afterA: Box,
  afterB: Box,
  path: string,
  axis: "x" | "y",
  tolerance: number,
): Violation | null {
  const beforeEnd = beforeA[axis] + (axis === "x" ? beforeA.w : beforeA.h);
  if (beforeB[axis] < beforeEnd - tolerance || beforeB[axis] - beforeA[axis] <= tolerance) return null;
  if (afterB[axis] + tolerance >= afterA[axis]) return null;
  const diff = `${axis}(b)-${axis}(a)=${signed(round(afterB[axis] - afterA[axis]))}`;
  return {
    check: "order",
    path,
    expected: { axis, order: "a <= b", reference: { a: round(beforeA[axis]), b: round(beforeB[axis]) } },
    actual: { axis, a: round(afterA[axis]), b: round(afterB[axis]), diff },
  };
}

function checkSideBySidePair(a: PairedBox, b: PairedBox, path: string, tolerance: number): Violation | null {
  const verticalOverlap = a.before.y < b.before.y + b.before.h && b.before.y < a.before.y + a.before.h;
  const refRightOf = a.before.x + a.before.w <= b.before.x + tolerance && verticalOverlap;
  if (!refRightOf || b.after.x + tolerance >= a.after.x + a.after.w) return null;
  return {
    check: "position",
    path,
    expected: { relation: "right-of", reference: { a: a.before, b: b.before } },
    actual: { a: a.after, b: b.after, diff: `gap=${signed(round(b.after.x - (a.after.x + a.after.w)))}px` },
  };
}

function checkColumnParity(paired: readonly PairedBox[], path: string, tolerance: number): Violation[] {
  const beforeBoxes = paired.map((p) => p.before);
  const afterBoxes = paired.map((p) => p.after);
  const beforeCols = inferColumnCount(beforeBoxes, tolerance);
  const afterCols = inferColumnCount(afterBoxes, tolerance);
  const beforeDir = inferDirection(beforeBoxes, tolerance);
  if ((beforeDir !== "column" && beforeCols < 2) || beforeCols === afterCols) return [];
  return [
    {
      check: "columns",
      path,
      expected: { columns: beforeCols, direction: beforeDir },
      actual: {
        columns: afterCols,
        direction: inferDirection(afterBoxes, tolerance),
        items: paired.map((p) => ({ index: p.index, x: round(p.after.x), y: round(p.after.y) })),
      },
    },
  ];
}

function checkPairGeometry(
  a: PairedBox,
  b: PairedBox,
  beforeDir: FlowDirection,
  path: string,
  tolerance: number,
): Violation[] {
  const violations: Violation[] = [];
  const axis = beforeDir === "row" ? "x" : beforeDir === "column" ? "y" : null;
  const ordered = axis ? checkOrderPair(a.before, b.before, a.after, b.after, path, axis, tolerance) : null;
  if (ordered) violations.push(ordered);
  const positioned = checkSideBySidePair(a, b, path, tolerance);
  if (positioned) violations.push(positioned);
  return violations;
}

function pairInstances(expected: readonly Instance[], actual: readonly Instance[]): PairedBox[] {
  const paired: PairedBox[] = [];
  for (let i = 0; i < Math.min(expected.length, actual.length); i++) {
    const before = expected[i]?.bbox;
    const after = actual[i]?.bbox;
    if (before && after) paired.push({ index: i, before, after, componentId: expected[i]?.componentId ?? String(i) });
  }
  return paired;
}

/**
 * Derive structural layout checks (column count, horizontal/vertical order,
 * and relative region positioning) from a reference sibling group.
 */
export function verifyReferenceGeometry(
  expected: readonly Instance[],
  actual: readonly Instance[],
  path: string,
  tolerance = LAYOUT_TOLERANCE,
): Violation[] {
  const paired = pairInstances(expected, actual);
  if (paired.length < 2) return [];
  const beforeDir = inferDirection(
    paired.map((p) => p.before),
    tolerance,
  );
  const violations = checkColumnParity(paired, path, tolerance);
  for (let i = 0; i < paired.length; i++) {
    for (let j = i + 1; j < paired.length; j++) {
      const a = paired[i];
      const b = paired[j];
      if (!a || !b) continue;
      violations.push(
        ...checkPairGeometry(a, b, beforeDir, `${path}[${String(a.index)},${String(b.index)}]`, tolerance),
      );
    }
  }
  return violations;
}

function readDomElementBox(selector: string): DomBox | null {
  const el = document.querySelector(selector);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const visible =
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    Number(style.opacity) > 0 &&
    rect.width > 0 &&
    rect.height > 0;
  return {
    x: Math.round(rect.x * 10) / 10,
    y: Math.round(rect.y * 10) / 10,
    w: Math.round(rect.width * 10) / 10,
    h: Math.round(rect.height * 10) / 10,
    visible,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  };
}

function evaluateItemBoxes(page: Page, container: string, item: string) {
  return page.evaluate(
    ([containerSelector, itemSelector]: [string, string]) => {
      const c = document.querySelector(containerSelector);
      if (!c) return { found: false, items: [] };
      const items = Array.from(c.querySelectorAll(itemSelector))
        .map((el) => {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          const visible =
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            Number(style.opacity) > 0 &&
            rect.width > 0 &&
            rect.height > 0;
          return {
            x: Math.round(rect.x * 10) / 10,
            y: Math.round(rect.y * 10) / 10,
            w: Math.round(rect.width * 10) / 10,
            h: Math.round(rect.height * 10) / 10,
            visible,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
          };
        })
        .filter((x) => x.visible);
      return { found: true, items };
    },
    [container, item] as [string, string],
  );
}

function rectOverlaps(a: Box, b: Box, tolerance: number): boolean {
  const width = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return width > tolerance && height > tolerance;
}

function meetsRelation(relation: "right-of" | "left-of" | "below" | "above", target: Box, anchor: Box, tol: number) {
  if (relation === "right-of") return target.x + tol >= anchor.x + anchor.w;
  if (relation === "left-of") return target.x + target.w <= anchor.x + tol;
  if (relation === "below") return target.y + tol >= anchor.y + anchor.h;
  return target.y + target.h <= anchor.y + tol;
}

function visibleBoxDimensions(box: DomBox | null): { visible: boolean; w: number; h: number } | null {
  return box ? { visible: box.visible, w: box.w, h: box.h } : null;
}

function checkVisibleInvariant(rule: Extract<GeometryInvariant, { kind: "visible" }>, box: DomBox | null): Violation[] {
  const minW = rule.minWidth ?? 1;
  const minH = rule.minHeight ?? 1;
  if (box?.visible && box.w >= minW && box.h >= minH) return [];
  return [
    {
      check: "visible",
      path: rule.label ?? rule.selector,
      expected: { visible: true, minWidth: minW, minHeight: minH, selector: rule.selector },
      actual: visibleBoxDimensions(box),
    },
  ];
}

function visibleOrNull(box: DomBox | null): DomBox | null {
  return box?.visible ? box : null;
}

function checkPositionInvariant(
  rule: Extract<GeometryInvariant, { kind: "position" }>,
  target: DomBox | null,
  anchor: DomBox | null,
  tol: number,
): Violation[] {
  const path = rule.label ?? `${rule.selector} ${rule.relation} ${rule.relativeTo}`;
  if (!target?.visible || !anchor?.visible) {
    return [
      {
        check: "position",
        path,
        expected: { relation: rule.relation, selector: rule.selector, relativeTo: rule.relativeTo },
        actual: { target: visibleOrNull(target), anchor: visibleOrNull(anchor) },
      },
    ];
  }
  if (meetsRelation(rule.relation, target, anchor, tol)) return [];
  return [
    {
      check: "position",
      path,
      expected: { relation: rule.relation, anchor },
      actual: { target, diff: formatBoxDiff(anchor, target) },
    },
  ];
}

function checkMinItems(
  check: "columns" | "direction",
  expected: number | "row" | "column",
  path: string,
  minItems: number | undefined,
  foundItems: number,
): Violation[] {
  if (minItems === undefined || foundItems >= minItems) return [];
  return [{ check, path, expected: { expected, minItems }, actual: { foundItems } }];
}

function checkColumnsInvariant(
  rule: Extract<GeometryInvariant, { kind: "columns" }>,
  result: { found: boolean; items: DomBox[] },
  tol: number,
): Violation[] {
  const path = rule.label ?? `${rule.container} > ${rule.item}`;
  if (!result.found) return [{ check: "columns", path, expected: rule.expected, actual: "container not found" }];
  const tooFew = checkMinItems("columns", rule.expected, path, rule.minItems, result.items.length);
  if (tooFew.length) return tooFew;
  if (result.items.length < 2) return [];
  const actual = inferColumnCount(result.items, tol);
  if (actual === rule.expected) return [];
  return [
    {
      check: "columns",
      path,
      expected: rule.expected,
      actual: { columns: actual, items: result.items.map((item) => ({ x: item.x, y: item.y, w: item.w, h: item.h })) },
    },
  ];
}

function checkDirectionInvariant(
  rule: Extract<GeometryInvariant, { kind: "direction" }>,
  result: { found: boolean; items: DomBox[] },
  tol: number,
): Violation[] {
  const path = rule.label ?? `${rule.container} > ${rule.item}`;
  if (!result.found) return [{ check: "direction", path, expected: rule.expected, actual: "container not found" }];
  const tooFew = checkMinItems("direction", rule.expected, path, rule.minItems, result.items.length);
  if (tooFew.length) return tooFew;
  if (result.items.length < 2) return [];
  const actual = inferDirection(result.items, tol);
  if (actual === rule.expected) return [];
  return [
    {
      check: "direction",
      path,
      expected: rule.expected,
      actual: { direction: actual, items: result.items.map((item) => ({ x: item.x, y: item.y })) },
    },
  ];
}

function orderPairViolation(a: DomBox, b: DomBox, axis: "x" | "y", label: string, tol: number): Violation | null {
  if (b[axis] + tol >= a[axis]) return null;
  const diff = `${axis}(b)-${axis}(a)=${signed(round(b[axis] - a[axis]))}`;
  return { check: "order", path: label, expected: { axis, order: "a <= b" }, actual: { a: a[axis], b: b[axis], diff } };
}

function orderLabel(path: string, selectors: readonly string[], i: number): string {
  return `${path} [${selectors[i] ?? String(i)} before ${selectors[i + 1] ?? String(i + 1)}]`;
}

function checkOrderInvariant(
  rule: Extract<GeometryInvariant, { kind: "order" }>,
  boxes: (DomBox | null)[],
  tol: number,
): Violation[] {
  const path = rule.label ?? rule.selectors.join(" -> ");
  const missing = rule.selectors.filter((_, i) => !boxes[i]?.visible);
  if (missing.length) {
    return [{ check: "order", path, expected: { axis: rule.axis, selectors: rule.selectors }, actual: { missing } }];
  }
  const violations: Violation[] = [];
  for (let i = 0; i < boxes.length - 1; i++) {
    const a = boxes[i];
    const b = boxes[i + 1];
    if (!a || !b) continue;
    const found = orderPairViolation(a, b, rule.axis, orderLabel(path, rule.selectors, i), tol);
    if (found) violations.push(found);
  }
  return violations;
}

function overlapPairViolation(
  a: DomBox | null | undefined,
  b: DomBox | null | undefined,
  label: string,
  tol: number,
): Violation | null {
  if (!a?.visible || !b?.visible || !rectOverlaps(a, b, tol)) return null;
  return { check: "overlap", path: label, expected: "disjoint bounding boxes", actual: { a, b } };
}

function checkNoOverlapInvariant(
  rule: Extract<GeometryInvariant, { kind: "no-overlap" }>,
  boxes: (DomBox | null)[],
  tol: number,
): Violation[] {
  const path = rule.label ?? rule.selectors.join(" vs ");
  const violations: Violation[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const pairLabel = `${path} [${rule.selectors[i] ?? String(i)}, ${rule.selectors[j] ?? String(j)}]`;
      const found = overlapPairViolation(boxes[i], boxes[j], pairLabel, tol);
      if (found) violations.push(found);
    }
  }
  return violations;
}

async function checkNoOverflowInvariant(
  page: Page,
  rule: Extract<GeometryInvariant, { kind: "no-overflow" }>,
  tol: number,
): Promise<Violation[]> {
  const box = rule.selector
    ? await page.evaluate(readDomElementBox, rule.selector)
    : await page.evaluate(() => ({
        x: 0,
        y: 0,
        w: document.documentElement.clientWidth,
        h: document.documentElement.clientHeight,
        visible: true,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
  if (!box || box.scrollWidth <= box.clientWidth + tol) return [];
  return [
    {
      check: "overflow",
      path: rule.label ?? rule.selector ?? "document",
      expected: { maxScrollWidth: box.clientWidth },
      actual: {
        scrollWidth: box.scrollWidth,
        clientWidth: box.clientWidth,
        overflowPx: round(box.scrollWidth - box.clientWidth),
      },
    },
  ];
}

async function evaluateInvariant(page: Page, rule: GeometryInvariant, tol: number): Promise<Violation[]> {
  switch (rule.kind) {
    case "visible":
      return checkVisibleInvariant(rule, await page.evaluate(readDomElementBox, rule.selector));
    case "position":
      return checkPositionInvariant(
        rule,
        await page.evaluate(readDomElementBox, rule.selector),
        await page.evaluate(readDomElementBox, rule.relativeTo),
        tol,
      );
    case "columns":
      return checkColumnsInvariant(rule, await evaluateItemBoxes(page, rule.container, rule.item), tol);
    case "direction":
      return checkDirectionInvariant(rule, await evaluateItemBoxes(page, rule.container, rule.item), tol);
    case "order":
      return checkOrderInvariant(
        rule,
        await Promise.all(rule.selectors.map((sel) => page.evaluate(readDomElementBox, sel))),
        tol,
      );
    case "no-overlap":
      return checkNoOverlapInvariant(
        rule,
        await Promise.all(rule.selectors.map((sel) => page.evaluate(readDomElementBox, sel))),
        tol,
      );
    case "no-overflow":
      return checkNoOverflowInvariant(page, rule, tol);
  }
}

/** Evaluate explicit structural DOM geometry invariants on a live Chromium page. */
export async function evaluateGeometryInvariants(
  page: Page,
  invariants: readonly GeometryInvariant[],
  viewport: Viewport,
): Promise<Violation[]> {
  const violations: Violation[] = [];
  for (const rule of invariants) {
    if (rule.viewports && !rule.viewports.includes(viewport.width)) continue;
    violations.push(...(await evaluateInvariant(page, rule, rule.tolerance ?? LAYOUT_TOLERANCE)));
  }
  return violations;
}

export function formatViolationSummary(
  screens: readonly {
    screenId: string;
    results: readonly {
      fixture: string;
      viewport: Viewport;
      theme: string;
      frameId?: string;
      violations: readonly Violation[];
    }[];
  }[],
): string {
  const lines: string[] = [];
  for (const screen of screens) {
    for (const result of screen.results) {
      if (result.violations.length === 0) continue;
      const frame = result.frameId ? ` [${result.frameId}]` : "";
      lines.push(
        `FAIL ${screen.screenId}/${result.fixture} ${String(result.viewport.width)}x${String(result.viewport.height)} ${result.theme}${frame} (${String(result.violations.length)}):`,
      );
      for (const v of result.violations.slice(0, 20)) {
        lines.push(
          `  - [${v.check}] ${v.path}: expected=${JSON.stringify(v.expected)} actual=${JSON.stringify(v.actual)}`,
        );
      }
      if (result.violations.length > 20) lines.push(`  ... +${String(result.violations.length - 20)} more`);
    }
  }
  return lines.join("\n");
}
