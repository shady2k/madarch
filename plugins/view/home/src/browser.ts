import { element, link, record, type HomePage } from "@madarch/contract-ui";

interface SectionInfo {
  readonly id: string;
  readonly label: string;
  readonly listOperation: string;
}

interface HomeMeta {
  readonly title: string;
  readonly description: string;
  readonly sections: readonly SectionInfo[];
  readonly visibleIds: ReadonlySet<string> | null;
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const pickText = (
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
  key: string,
  fb: string,
) => str(a?.[key]) ?? str(b?.[key]) ?? fb;

function parseSection(item: unknown): SectionInfo | undefined {
  const rec = record(item);
  if (!rec) return undefined;
  const id = str(rec["id"]);
  const label = str(rec["label"]);
  const listOperation = str(rec["listOperation"]);
  return id && label && listOperation ? { id, label, listOperation } : undefined;
}

function parseSections(raw: unknown): readonly SectionInfo[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(parseSection).filter((s): s is SectionInfo => s !== undefined);
}

function parseVisible(state: Record<string, unknown> | undefined): ReadonlySet<string> | null {
  const settings = record(state?.["settings"]);
  const visible = settings?.["visibleSections"];
  if (!Array.isArray(visible)) return null;
  return new Set(visible.filter((item): item is string => typeof item === "string"));
}

function extractMeta(raw: Record<string, unknown> | undefined, fallback: HomeMeta): HomeMeta {
  if (!raw) return fallback;
  const state = record(raw["state"]);
  const preset = record(raw["preset"]);
  return {
    title: pickText(state, preset, "title", fallback.title),
    description: pickText(state, preset, "description", ""),
    sections: parseSections(raw["sections"]),
    visibleIds: parseVisible(state),
  };
}

async function loadMeta({ operations, invoke, signal }: HomePage): Promise<HomeMeta> {
  const fallback: HomeMeta = { title: "Рабочее пространство", description: "", sections: [], visibleIds: null };
  if (!operations.some((op) => op.name === "template.state")) return fallback;
  try {
    return extractMeta(record(await invoke("template.state", {}, signal)), fallback);
  } catch {
    return fallback;
  }
}

function countOf(value: unknown): number {
  const rec = record(value);
  if (typeof rec?.["total"] === "number") return rec["total"];
  const items = rec?.["items"] ?? value;
  return Array.isArray(items) ? items.length : 0;
}

async function sectionCard(
  label: string,
  operation: string,
  invoke: HomePage["invoke"],
  signal: AbortSignal,
): Promise<HTMLElement> {
  const card = element("section", undefined, "record-section");
  const heading = element("h2");
  heading.append(link(label, "collection", operation));
  let total = 0;
  try {
    total = countOf(await invoke(operation, {}, signal));
  } catch {
    total = 0;
  }
  card.append(heading, element("p", `Записей: ${String(total)}`));
  return card;
}

function resolveItems(page: HomePage, meta: HomeMeta): Array<{ label: string; operation: string }> {
  const collections = new Map(page.operations.filter((op) => op.collection).map((op) => [op.name, op]));
  if (meta.sections.length > 0) {
    return meta.sections
      .filter((s) => (!meta.visibleIds || meta.visibleIds.has(s.id)) && collections.has(s.listOperation))
      .map((s) => ({ label: s.label, operation: s.listOperation }));
  }
  return [...collections.values()].map((op) => ({ label: op.collection?.label ?? op.name, operation: op.name }));
}

export default async function home(page: HomePage): Promise<HTMLElement> {
  const container = element("div");
  const meta = await loadMeta(page);
  container.append(element("h1", meta.title));
  if (meta.description) container.append(page.renderBlock("markdown", meta.description));
  const items = resolveItems(page, meta);
  if (!items.length) {
    container.append(element("p", "Разделы не подключены."));
    return container;
  }
  const cards = await Promise.all(
    items.map(({ label, operation }) => sectionCard(label, operation, page.invoke, page.signal)),
  );
  container.append(...cards);
  return container;
}
