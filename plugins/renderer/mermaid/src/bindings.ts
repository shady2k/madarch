import type { GraphNodeData, RenderInput } from "@madarch/contract-renderer";
import { flowEdgeId } from "./flowchart.ts";
import { orderedSteps, participantIds } from "./sequence.ts";
import { safeHref } from "./text.ts";

function bind(element: Element, binding: Pick<GraphNodeData, "id" | "href" | "title">): void {
  element.setAttribute("data-diagram-id", binding.id);
  if (element.matches('[data-et="participant"], .messageText')) element.setAttribute("tabindex", "0");
  const href = safeHref(binding.href);
  if (href) element.setAttribute("data-diagram-href", href);
  if (binding.title !== undefined) element.setAttribute("data-diagram-title", binding.title);
}

const hasBindings = ({ sequence, nodes, edges }: RenderInput) =>
  Boolean(sequence || (nodes && edges?.some(flowEdgeId)));
export function bindDiagram(svg: string, input: RenderInput): string {
  if (typeof input.source === "string" || (!input.erd && !hasBindings(input))) return svg;
  const root = new DOMParser().parseFromString(svg, "image/svg+xml").querySelector("svg");
  if (!root) throw new Error("Mermaid produced an invalid SVG");
  if (input.erd) bindErd(root, input.erd);
  else if (input.sequence) bindSequence(root, input.sequence);
  else bindFlowchart(root, input.edges ?? []);
  return new XMLSerializer().serializeToString(root);
}

function bindErd(root: Element, erd: NonNullable<RenderInput["erd"]>): void {
  const ids = new Set(erd.entities.map(({ id }) => id));
  for (const node of root.querySelectorAll("g.node[id]")) {
    const localId = root.id && node.id.startsWith(`${root.id}-`) ? node.id.slice(root.id.length + 1) : node.id;
    const id = /^entity-(.+)-\d+$/.exec(localId)?.[1];
    if (id && ids.has(id)) {
      node.setAttribute("data-diagram-id", id);
      node.setAttribute("data-et", "node");
    }
  }
}

function bindSequence(root: Element, sequence: NonNullable<RenderInput["sequence"]>): void {
  const ids = participantIds(sequence);
  const participants = new Map(sequence.participants.map((p) => [ids.get(p.id) ?? "", p]));
  for (const element of root.querySelectorAll('[data-et="participant"]')) {
    const participant = participants.get(element.getAttribute("data-id") ?? "");
    if (participant) bind(element, participant);
  }
  // This DSL emits exactly one Mermaid arrow for each ordered step.
  const steps = orderedSteps(sequence);
  const arrows = root.querySelectorAll('[data-et="message"]');
  if (arrows.length !== steps.length) throw new Error("Sequence message bindings do not match rendered arrows");
  const labels = root.querySelectorAll(".messageText");
  arrows.forEach((arrow, index) => {
    const step = steps[index];
    if (!step) return;
    bind(arrow, step);
    const label = labels.length === arrows.length ? labels[index] : undefined;
    if (label) {
      bind(label, step);
      label.setAttribute("data-et", "message");
    }
  });
}

function bindFlowchart(root: Element, edges: NonNullable<RenderInput["edges"]>): void {
  const elements = new Map([...root.querySelectorAll("path[data-id]")].map((el) => [el.getAttribute("data-id"), el]));
  edges.forEach((edge, index) => {
    const id = flowEdgeId(edge, index);
    if (!id) return;
    const element = elements.get(id);
    if (element) bind(element, { ...edge, id: edge.id || id });
  });
}
