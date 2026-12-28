import type { UiSlots } from "@madarch/contract-ui";

export default ((_, source, _dispatch, options) => {
  const host = document.createElement("div");
  const ru = document.documentElement.lang.startsWith("ru");
  const unavailable = () => {
    host.textContent = ru ? "Не удалось построить диаграмму" : "Diagram could not be rendered";
  };
  if (!options?.invoke || !options.signal) {
    unavailable();
    return host;
  }
  const { invoke, signal } = options;
  void invoke("archify.preview", { source }, signal)
    .then((result) => {
      if (signal.aborted) return;
      const html = (result as { html?: unknown } | null)?.html;
      if (typeof html !== "string") return unavailable();
      const frame = document.createElement("iframe");
      frame.title = "Archify";
      frame.className = "block h-[65vh] w-full border-0";
      frame.setAttribute("sandbox", "");
      frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"><style>.diagram-container > svg { width: 100% !important; min-width: 0 !important; height: auto !important; }</style>${html}`;
      host.replaceChildren(frame);
    })
    .catch(() => {
      if (!signal.aborted) unavailable();
    });
  return host;
}) satisfies UiSlots["renderer"];
