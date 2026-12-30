import DOMPurify from "dompurify";
import { marked } from "marked";
import type { UiSlots } from "@madarch/contract-ui";
import { attachInteractiveFragments } from "./fragments.ts";

const markdown: UiSlots["renderer"] = (_format, source, renderBlock, options) => {
  const node = document.createElement("article");
  const html = marked.parse(source, { async: false });
  node.append(DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, RETURN_DOM_FRAGMENT: true }));
  for (const block of node.querySelectorAll("pre > code.language-mermaid")) {
    block.parentElement?.replaceWith(renderBlock("mermaid", block.textContent));
  }
  if (options?.onActivate) {
    attachInteractiveFragments(node, options.onActivate);
  }
  return node;
};

export default markdown;
