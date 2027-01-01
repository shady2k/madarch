import { isDeepStrictEqual } from "node:util";
import { formatBoxDiff, verifyReferenceGeometry } from "./screen-geometry.ts";
import type { Box, Instance, Reference, Violation } from "./screen-model.ts";
import type { Page } from "playwright-core";

function readMarkers() {
  const component = "[data-ui-component]";
  const slot = "[data-ui-slot]";
  const nodes = Array.from(document.querySelectorAll(`#app ${component}`));
  const indices = new Map(nodes.map((node, index) => [node, index]));
  function dimensions(node: Element): Box | null {
    const range = document.createRange();
    range.selectNodeContents(node);
    const { x, y, width, height } = range.getBoundingClientRect();
    return width > 0 && height > 0 && getComputedStyle(node).visibility === "visible"
      ? { x, y, w: width, h: height }
      : null;
  }
  function slotOf(node: Element, ancestor: Element | null): string {
    const boundary = node.parentElement?.closest(slot);
    if (boundary && (!ancestor || ancestor.contains(boundary))) {
      return boundary.getAttribute("data-ui-slot") ?? "children";
    }
    return ancestor ? "children" : "root";
  }
  return nodes.map((node) => {
    const ancestor = node.parentElement?.closest(component) ?? null;
    return {
      parent: ancestor ? (indices.get(ancestor) ?? -1) : -1,
      componentId: node.getAttribute("data-ui-component") ?? "",
      slot: slotOf(node, ancestor),
      props: JSON.parse(node.getAttribute("data-ui-props") ?? "{}") as Instance["props"],
      bbox: dimensions(node),
    };
  });
}

function readDiagnostics() {
  const root = document.querySelector("#app") ?? document.body;
  const controls = "button,a,input,select,textarea,img,svg,[role],[style]";
  const candidates = root.querySelectorAll(`${controls},h1,h2,h3,p,li,td,th,div,span`);
  function unowned(node: Element): boolean {
    if (node.closest("[data-ui-renderer]") || node.getClientRects().length === 0) return false;
    const style = getComputedStyle(node);
    if (style.visibility !== "visible" || Number(style.opacity) === 0) return false;
    const owner = node.closest("[data-ui-component]");
    const slot = node.closest("[data-ui-slot]");
    return !owner || Boolean(slot && owner.contains(slot));
  }
  const unmarked = [...candidates].filter(
    (node) =>
      unowned(node) &&
      (node.matches(controls) ||
        [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent?.trim())),
  );
  return {
    width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    unowned: unmarked.map(
      (node) => `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""}: ${node.textContent.trim().slice(0, 80)}`,
    ),
    errors: [
      ...root.querySelectorAll(
        "[data-diagram-error='1'],[data-testid='diagram-error-pane'],[data-testid='diagram-error-notice']",
      ),
    ].map((node) => node.getAttribute("data-diagram-error-detail") ?? node.textContent),
  };
}

function toTree(markers: ReturnType<typeof readMarkers>): Instance[] {
  const instances: Instance[] = [];
  const indexed = new Map<number, Instance>();
  for (const [i, { parent, ...item }] of markers.entries()) {
    if (!item.bbox) continue;
    const entry = { ...item, children: [] };
    indexed.set(i, entry);
    (indexed.get(parent)?.children ?? instances).push(entry);
  }
  return instances;
}

type Capture = ReturnType<typeof readDiagnostics> & { instances: Instance[] };
const tolerance = 2;
const axes = ["x", "y", "w", "h"] as const;

function compareBox(path: string, expected: Box | null, actual: Box | null): Violation[] {
  if (!expected) return [];
  if (actual && axes.every((axis) => Math.abs(expected[axis] - actual[axis]) <= tolerance)) return [];
  return [
    {
      check: "bbox",
      path,
      expected,
      actual: actual ? { ...actual, diff: formatBoxDiff(expected, actual) } : null,
    },
  ];
}

function compareInstance(
  expected: Instance,
  actual: Instance,
  path: string,
  aliases: ReadonlyMap<string, string>,
): Violation[] {
  const component = aliases.get(expected.componentId) ?? expected.componentId;
  const actualKey = [actual.componentId, actual.slot];
  const expectedKey = [component, expected.slot];
  if (!isDeepStrictEqual(expectedKey, actualKey)) {
    return [{ check: "instance", path, expected: expectedKey, actual: actualKey }];
  }
  const props = Object.entries(expected.props).flatMap(([key, value]) =>
    isDeepStrictEqual(value, actual.props[key])
      ? []
      : [{ check: "prop", path: `${path}.${key}`, expected: value, actual: actual.props[key] ?? null }],
  );
  return [
    ...props,
    ...compareBox(path, expected.bbox, actual.bbox),
    ...compareTree(expected.children, actual.children, path, aliases),
  ];
}

function overlaps(a?: Box | null, b?: Box | null): boolean {
  if (!a || !b) return false;
  const width = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return width > tolerance && height > tolerance;
}

function newOverlap(before: Instance[], after: Instance[], i: number, j: number): boolean {
  const a = before[i]?.bbox;
  const b = before[j]?.bbox;
  return Boolean(a && b && !overlaps(a, b) && overlaps(after[i]?.bbox, after[j]?.bbox));
}

function checkSiblingOverlap(before: Instance[], after: Instance[], path: string): Violation[] {
  const violations: Violation[] = [];
  for (let i = 0; i < before.length; i++) {
    for (let j = i + 1; j < before.length; j++) {
      if (newOverlap(before, after, i, j)) {
        violations.push({
          check: "overlap",
          path: `${path}[${String(i)},${String(j)}]`,
          expected: "disjoint sibling boxes",
          actual: [after[i]?.bbox, after[j]?.bbox],
        });
      }
    }
  }
  return violations;
}

function visibleReferences(items: Instance[]): Instance[] {
  return items.flatMap((item) => {
    const children = visibleReferences(item.children);
    return item.bbox || children.length ? [{ ...item, children }] : [];
  });
}

function comparePosition(
  a: Instance | undefined,
  b: Instance | undefined,
  path: string,
  aliases: ReadonlyMap<string, string>,
): Violation[] {
  if (a && b) return compareInstance(a, b, path, aliases);
  return [{ check: "instance", path, expected: a?.componentId ?? null, actual: b?.componentId ?? null }];
}

function compareTree(
  expected: Instance[],
  actual: Instance[],
  path: string,
  aliases: ReadonlyMap<string, string>,
): Violation[] {
  const violations: Violation[] = [];
  for (const slot of new Set([...expected, ...actual].map((item) => item.slot))) {
    const before = expected.filter((item) => item.slot === slot);
    const after = actual.filter((item) => item.slot === slot);
    violations.push(...checkSiblingOverlap(before, after, `${path}/${slot}`));
    violations.push(...verifyReferenceGeometry(before, after, `${path}/${slot}`));
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      const next = `${path}/${slot}[${String(i)}]`;
      const a = before[i];
      const b = after[i];
      violations.push(...comparePosition(a, b, next, aliases));
    }
  }
  return violations;
}

function horizontal(instances: Instance[], width: number, path: string): Violation[] {
  return instances.flatMap((item, i) => {
    const next = `${path}/${item.componentId}[${String(i)}]`;
    const actual = item.bbox;
    const offscreen = actual && (actual.x < -tolerance || actual.x + actual.w > width + tolerance);
    return [
      ...(offscreen ? [{ check: "viewport", path: next, expected: { left: 0, right: width }, actual }] : []),
      ...horizontal(item.children, width, next),
    ];
  });
}

export function verifyRuntime(live: Capture): Violation[] {
  const overflow =
    live.scrollWidth > live.width + tolerance
      ? [
          {
            check: "overflow",
            path: "document",
            expected: { maxScrollWidth: live.width },
            actual: {
              scrollWidth: live.scrollWidth,
              clientWidth: live.width,
              overflowPx: Math.round((live.scrollWidth - live.width) * 10) / 10,
            },
          },
        ]
      : [];
  return [
    ...overflow,
    ...horizontal(live.instances, live.width, ""),
    ...live.unowned.map((actual) => ({
      check: "ownership",
      path: actual,
      expected: "registered component or renderer",
      actual,
    })),
    ...live.errors.map((actual) => ({ check: "diagram-error", path: "renderer", expected: [], actual })),
  ];
}

export function verifyCapture(reference: Reference, live: Capture, aliases: ReadonlyMap<string, string>): Violation[] {
  const comparisons = compareTree(visibleReferences(reference.instances), live.instances, "", aliases);
  return [...comparisons.map((violation) => ({ ...violation, frameId: reference.frameId })), ...verifyRuntime(live)];
}

export async function snapshot(page: Page): Promise<Capture> {
  const markers = await page.evaluate(readMarkers);
  return { instances: toTree(markers), ...(await page.evaluate(readDiagnostics)) };
}
