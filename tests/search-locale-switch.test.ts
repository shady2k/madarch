import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  installLocalization,
  localization,
  type Dictionaries,
  type Localization,
} from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import Search from "../plugins/ui/search/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeI18n(): Localization {
  let lang = "en";
  return {
    language: () => lang,
    languages: () => ["en", "ru"],
    select: (code) => {
      lang = code;
    },
    subscribe: () => () => {},
    translate: (_ns, dicts: Dictionaries, key) => dicts[lang]?.[key] ?? dicts.en?.[key] ?? key,
  };
}

const lookup = createComponentLookup(
  new Map<string, { render: UiReactComponent; framework: "react" }>([
    ["ui.input", { render: Input as UiReactComponent, framework: "react" }],
  ]),
);

const entities = defineEntityTestOperation("fixture.entities", graphRow);
const OPS: UiComponentContext["operations"] = [
  {
    name: "fixture.entities",
    owner: "fixture",
    description: "Entities",
    collection: { space: "Core", label: "Entities", columns: ["title"] },
  },
  {
    name: "glossary-term.list",
    owner: "glossary-term",
    description: "Glossary",
    collection: {
      space: "Docs",
      label: "Glossary",
      titleField: "name",
      summaryField: "definition",
      columns: ["name"],
      locales: { en: { title: "Lexicon" }, ru: { title: "Лексикон" } },
    },
  },
];

const SEARCH_PROPS = {
  query: "edge",
  collections: { "glossary-term.list": { navigation: { searchGroup: { key: "lexicon", labelKey: "title" } } } },
  glossaryOperation: "glossary-term.list",
};

function makeShell() {
  let rerender: ((code: string) => void) | undefined;
  const Shell: UiReactComponent = ({ context }) => {
    const [lang, setLang] = SharedReact.useState("en");
    rerender = setLang;
    return SharedReact.createElement(Search, { context, props: { ...SEARCH_PROPS, label: lang } });
  };
  return { Shell, setLang: (code: string) => rerender?.(code) };
}

function makeCtx(calls: string[]): UiComponentContext {
  return {
    instanceId: "search-lang",
    componentId: "ui.search",
    operations: OPS,
    invoke: (op) => {
      calls.push(op);
      return Promise.resolve(
        op === entities.name
          ? { items: [{ id: "e1", title: "Edge Router" }] }
          : { items: [{ id: "g1", name: "Edge", definition: "Graph link" }] },
      );
    },
    signal: new AbortController().signal,
    component: lookup,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

const heading = (el: HTMLElement, group: string) => el.querySelector(`[data-search-group="${group}"] > p`)?.textContent;

void test("Search re-translates default and custom group headings on language change without refetching", async () => {
  const prev = localization();
  const i18n = makeI18n();
  installLocalization(i18n);
  const calls: string[] = [];
  const ctx = makeCtx(calls);
  const [opsShell, boundShell] = [makeShell(), makeShell()];
  try {
    let el: HTMLElement | undefined;
    let boundEl: HTMLElement | undefined;
    await SharedReact.act(async () => {
      el = mountReactComponent(opsShell.Shell, ctx);
      boundEl = mountReactComponent(boundShell.Shell, {
        ...ctx,
        data: [{ id: "g1", name: "Edge", definition: "Graph link" }],
      });
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(el && boundEl);
    assert.equal(calls.length, 2);
    assert.deepEqual([heading(el, "entities"), heading(el, "lexicon")], ["Entities", "Lexicon"]);
    assert.equal(heading(boundEl, "lexicon"), "Lexicon");
    await SharedReact.act(async () => {
      i18n.select("ru");
      opsShell.setLang("ru");
      boundShell.setLang("ru");
      await Promise.resolve();
    });
    assert.deepEqual([heading(el, "entities"), heading(el, "lexicon")], ["Сущности", "Лексикон"]);
    assert.equal(heading(boundEl, "lexicon"), "Лексикон");
    assert.equal(calls.length, 2);
  } finally {
    installLocalization(prev);
  }
});
