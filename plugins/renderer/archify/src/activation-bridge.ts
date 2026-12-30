export const ARCHIFY_BRIDGE_CHANNEL = "madarch-archify-activate";

// Keep the body static: srcdoc inherits the containing page's script policy.
export const archifyBridgeScript = `(() => {
  const channel = ${JSON.stringify(ARCHIFY_BRIDGE_CHANNEL)};
  const token = document.currentScript?.dataset.token;
  const post = (type, id) => {
    if (typeof id !== "string" || !id || id.length > 240) return;
    parent.postMessage({ channel, token, type, id }, "*");
  };
  const bind = (el, type, id) => {
    if (!id) return;
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
    el.setAttribute("role", "button");
    el.style.cursor = "pointer";
    el.addEventListener("click", (event) => {
      event.stopPropagation();
      post(type, id);
    });
    el.addEventListener("keydown", (event) => {
      if (event.target !== el || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      event.stopPropagation();
      post(type, id);
    });
  };
  for (const node of document.querySelectorAll("[data-node-id]")) {
    const id = node.getAttribute("data-node-id");
    if (id) bind(node, id.startsWith("g_") ? "group" : "node", id);
  }
  for (const edge of document.querySelectorAll("g[data-edge-from]")) {
    const from = edge.getAttribute("data-edge-from") || "";
    const to = edge.getAttribute("data-edge-to") || "";
    const id = edge.getAttribute("data-edge-id") || (from && to ? from + "->" + to : "");
    if (id) bind(edge, "edge", id);
  }
})();`;
