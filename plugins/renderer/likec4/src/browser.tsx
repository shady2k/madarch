import { record, type UiSlots } from "@madarch/contract-ui";
import { createRoot } from "react-dom/client";
import Diagram from "./view.tsx";

export default ((_, source, _dispatch, options) => {
  const host = document.createElement("div");
  const fail = () => {
    const marker = document.createElement("div");
    marker.dataset.diagramError = "1";
    host.replaceChildren(marker);
  };
  const { invoke, signal } = options ?? {};
  if (!invoke || !signal || signal.aborted) {
    fail();
    return host;
  }
  void invoke("likec4.preview", { source }, signal)
    .then((raw) => {
      if (signal.aborted) return;
      const response = record(raw);
      const model = response?.mimeType === "application/json" ? record(response.model) : undefined;
      if (!model) {
        fail();
        return;
      }
      const root = createRoot(host);
      signal.addEventListener(
        "abort",
        () => {
          queueMicrotask(() => {
            root.unmount();
          });
        },
        { once: true },
      );
      root.render(<Diagram data={model} />);
    })
    .catch(() => {
      if (!signal.aborted) fail();
    });
  return host;
}) satisfies UiSlots["renderer"];
