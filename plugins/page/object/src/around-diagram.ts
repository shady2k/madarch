import { localization } from "@madarch/contract-i18n";
import type { UiDiagramFrameProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type AroundDiagramEngine = NonNullable<UiDiagramFrameProps["engines"]>[number];

export interface AroundDiagramGroup {
  readonly direction: "out" | "in";
  readonly label: string;
  readonly count: number;
}

const NODE_WIDTH = 220;
const NODE_HEIGHT = 64;
const COL_STEP = 340;
const ROW_STEP = 110;

function escapeMermaid(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', "\x27").replaceAll("\n", " ").trim();
}

function groupLabel(group: AroundDiagramGroup, numberFmt: Intl.NumberFormat): string {
  return `${group.label} · ${numberFmt.format(group.count)}`;
}

export function buildAroundMermaid(title: string, groups: readonly AroundDiagramGroup[]): string {
  const lines = ["graph LR", `  center["${escapeMermaid(title)}"]`];
  const numberFmt = new Intl.NumberFormat();
  for (const [index, group] of groups.entries()) {
    const nodeId = `g${String(index)}`;
    const label = escapeMermaid(groupLabel(group, numberFmt));
    lines.push(`  ${nodeId}["${label}"]`);
    if (group.direction === "out") lines.push(`  center --> ${nodeId}`);
    else lines.push(`  ${nodeId} --> center`);
  }
  return lines.join("\n");
}

export function buildAroundLikeC4(title: string, groups: readonly AroundDiagramGroup[]): string {
  const numberFmt = new Intl.NumberFormat();
  const modelLines = [
    `  center = entity ${JSON.stringify(title)}`,
    ...groups.map((group, index) => `  g${String(index)} = entity ${JSON.stringify(groupLabel(group, numberFmt))}`),
    ...groups.map((group, index) => {
      const nodeId = `g${String(index)}`;
      return group.direction === "out" ? `  center -> ${nodeId}` : `  ${nodeId} -> center`;
    }),
  ];
  return [
    "specification {",
    "  element entity",
    "}",
    "",
    "model {",
    ...modelLines,
    "}",
    "",
    "views {",
    "  view index {",
    `    title ${JSON.stringify(title)}`,
    "    include *",
    "  }",
    "}",
  ].join("\n");
}

function columnY(row: number, columnSize: number, maxRows: number): number {
  const offset = ((maxRows - columnSize) * ROW_STEP) / 2;
  return Math.round(offset + row * ROW_STEP);
}

function archifyNode(id: string, type: string, label: string, x: number, y: number): Record<string, unknown> {
  return { id, type, label, pos: [x, y], size: [NODE_WIDTH, NODE_HEIGHT] };
}

function buildArchifyComponents(title: string, groups: readonly AroundDiagramGroup[]): Record<string, unknown>[] {
  const numberFmt = new Intl.NumberFormat();
  const incoming = groups.map((group, index) => ({ group, index })).filter((item) => item.group.direction === "in");
  const outgoing = groups.map((group, index) => ({ group, index })).filter((item) => item.group.direction === "out");
  const maxRows = Math.max(1, incoming.length, outgoing.length);
  const centerX = incoming.length > 0 ? COL_STEP : 0;
  const outgoingX = centerX + COL_STEP;
  return [
    archifyNode("center", "cloud", title, centerX, columnY(0, 1, maxRows)),
    ...incoming.map((item, row) =>
      archifyNode(
        `g${String(item.index)}`,
        "backend",
        groupLabel(item.group, numberFmt),
        0,
        columnY(row, incoming.length, maxRows),
      ),
    ),
    ...outgoing.map((item, row) =>
      archifyNode(
        `g${String(item.index)}`,
        "backend",
        groupLabel(item.group, numberFmt),
        outgoingX,
        columnY(row, outgoing.length, maxRows),
      ),
    ),
  ];
}

export function buildAroundArchify(title: string, diagramTitle: string, groups: readonly AroundDiagramGroup[]): string {
  const components = buildArchifyComponents(title, groups);
  const connections = groups.map((group, index) => {
    const nodeId = `g${String(index)}`;
    return {
      id: `e${String(index)}`,
      from: group.direction === "out" ? "center" : nodeId,
      to: group.direction === "out" ? nodeId : "center",
      route: "auto",
    };
  });
  const locale = localization()?.language().startsWith("ru") ? "ru" : "en";
  return JSON.stringify(
    {
      schema_version: 1,
      diagram_type: "architecture",
      meta: {
        title: diagramTitle,
        subtitle: t("around-diagram-subtitle", {
          nodes: String(components.length),
          edges: String(connections.length),
        }),
        locale,
        output: "diagram.html",
      },
      components,
      connections,
    },
    null,
    2,
  );
}

export function buildAroundDiagramEngines(
  title: string,
  diagramTitle: string,
  groups: readonly AroundDiagramGroup[],
): readonly AroundDiagramEngine[] {
  return [
    { id: "archify", label: "Archify", format: "archify", source: buildAroundArchify(title, diagramTitle, groups) },
    { id: "mermaid", label: "Mermaid", format: "mermaid", source: buildAroundMermaid(title, groups) },
    { id: "likec4", label: "LikeC4", format: "likec4", source: buildAroundLikeC4(title, groups) },
  ];
}
