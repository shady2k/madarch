import type { UiSlots } from "@madarch/contract-ui";

const EMBED_STYLES = `<style>
  html, body { height: 100%; min-height: 0 !important; }
  body { margin: 0 !important; padding: 0 !important; }
  body > :not(.container), .container > :not(.diagram-container),
  .diagram-container > :not(svg) { display: none !important; }
  .container, .diagram-container { width: 100%; max-width: none !important; height: 100%; }
  .diagram-container { box-sizing: border-box; display: grid !important; place-items: center; }
  .diagram-container > svg { width: 100% !important; min-width: 0 !important; height: auto !important; }
</style>`;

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
      if (typeof html !== "string") {
        unavailable();
        return;
      }
      const frame = document.createElement("iframe");
      frame.title = "Archify";
      frame.className = "block h-[65vh] w-full border-0";
      frame.setAttribute("sandbox", "");
      frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">${EMBED_STYLES}${html}`;
      host.replaceChildren(frame);
    })
    .catch(() => {
      if (!signal.aborted) unavailable();
    });
  return host;
}) satisfies UiSlots["renderer"];
