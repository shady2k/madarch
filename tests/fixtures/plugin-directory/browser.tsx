import { createRoot } from "react-dom/client";
import { UiRuntimeContext } from "../../../plugins/interface/web/src/react-registry.tsx";
import { DirectoryFixture, directoryContext } from "./view.tsx";

createRoot(document.body).render(
  <UiRuntimeContext.Provider value={directoryContext}>
    <DirectoryFixture />
  </UiRuntimeContext.Provider>,
);
