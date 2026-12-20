import DOMPurify from "dompurify";
import { marked } from "marked";
import type { UiSlots } from "@madarch/contract-ui";

const markdown: UiSlots["renderer.v1"] = (_format, source, renderBlock) => {
  const node = document.createElement("article");
  const html = marked.parse(source, { async: false });
  node.append(DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, RETURN_DOM_FRAGMENT: true }));
  for (const block of node.querySelectorAll("pre > code.language-mermaid")) {
    block.parentElement?.replaceWith(renderBlock("mermaid", block.textContent));
  }
  return node;
};

export default markdown;
