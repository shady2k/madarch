import type { UiSlots } from "@madarch/contract-ui";

function label(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

export default ((format, source) => {
  const host = document.createElement("div");
  host.className = "diagram diagram-archify-browser";
  if (format !== "archify") return host;
  try {
    const model = JSON.parse(source) as Record<string, unknown>;
    const title = label((model.meta as Record<string, unknown> | undefined)?.title, "Archify");
    const components = Array.isArray(model.components)
      ? model.components
      : Array.isArray(model.entities)
        ? model.entities
        : [];
    const heading = document.createElement("p");
    heading.className = "m-0 mb-3 font-semibold text-ink";
    heading.textContent = title;
    host.append(heading);
    const list = document.createElement("ul");
    list.className = "m-0 grid min-w-0 list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2";
    for (const [index, item] of components.entries()) {
      const row = item as Record<string, unknown>;
      const card = document.createElement("li");
      card.className = "rounded border border-subtle bg-card p-2 text-small text-ink";
      card.textContent = label(row.label, label(row.name, `Node ${String(index + 1)}`));
      list.append(card);
    }
    host.append(list);
  } catch {
    const message = document.createElement("p");
    message.className = "m-0 text-small text-muted";
    message.textContent = "Archify diagram unavailable.";
    host.append(message);
  }
  return host;
}) satisfies UiSlots["renderer"];
