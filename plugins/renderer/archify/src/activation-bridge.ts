export const ARCHIFY_BRIDGE_CHANNEL = "madarch-archify-activate";

// Keep the body static: srcdoc inherits the containing page's script policy.
export const archifyBridgeScript = `(() => {
  const channel = ${JSON.stringify(ARCHIFY_BRIDGE_CHANNEL)};
  const token = document.currentScript?.dataset.token;
  const send = (data) => parent.postMessage({ channel, token, ...data }, "*");
  if (document.currentScript?.dataset.gestures === "true") {
    document.documentElement.style.touchAction = "none";
    const pointers = new Map();
    let dragged = false;
    const point = ({clientX, clientY}) => ({x: clientX, y: clientY});
    const forward = (event) => send({
      gesture: event.type, ...point(event), id: event.pointerId, kind: event.pointerType,
    });
    document.addEventListener("wheel", (event) => {
      event.preventDefault();
      send({
        gesture: "wheel", ...point(event), dx: event.deltaX, dy: event.deltaY,
        unit: event.deltaMode, zoom: event.ctrlKey,
      });
    }, {passive: false});
    document.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      if (!pointers.size) dragged = false;
      pointers.set(event.pointerId, point(event));
      if (pointers.size > 1) dragged = true;
      forward(event);
    });
    document.addEventListener("pointermove", (event) => {
      const start = pointers.get(event.pointerId);
      if (!start) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) dragged = true;
      if (dragged && event.pointerType === "mouse" && !event.target.hasPointerCapture(event.pointerId)) {
        event.target.setPointerCapture(event.pointerId);
      }
      forward(event);
    });
    for (const name of ["pointerup", "pointercancel", "pointerleave"]) {
      document.documentElement.addEventListener(name, (event) => {
        if (pointers.delete(event.pointerId)) forward(event);
      });
    }
    document.addEventListener("click", (event) => {
      if (!dragged || event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  }
  const post = (type, id) => {
    if (typeof id !== "string" || !id || id.length > 240) return;
    send({ type, id });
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
  if (document.currentScript?.dataset.activate !== "true") return;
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
