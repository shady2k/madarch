import type { UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import ChoiceMenu from "../plugins/ui/choice-menu/src/browser.tsx";
import DefinitionList from "../plugins/ui/definition-list/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Textarea from "../plugins/ui/textarea/src/browser.tsx";
import Relations from "../plugins/view/relations/src/browser.tsx";

const UI_MAP: Readonly<Record<string, unknown>> = {
  "ui.alert": Alert,
  "ui.badge": Badge,
  "ui.breadcrumb": Breadcrumb,
  "ui.button": Button,
  "ui.card": Card,
  "ui.choice-menu": ChoiceMenu,
  "ui.definition-list": DefinitionList,
  "ui.disclosure": Disclosure,
  "ui.form": Form,
  "ui.icon": Icon,
  "ui.input": (wp: Parameters<typeof Input>[0]) => {
    const { onChange, ...rest } = (wp.props ?? {}) as Record<string, unknown>;
    return Input({ ...wp, props: { ...rest, onInput: onChange } as never });
  },
  "ui.page-header": PageHeader,
  "ui.tabs": Tabs,
  "ui.textarea": Textarea,
  "view.relations": Relations,
};

export const cardComponentLookup = () =>
  createComponentLookup(
    new Map(
      Object.entries(UI_MAP).map(([id, render]) => [
        id,
        { render: render as UiReactComponent, framework: "react" as const },
      ]),
    ),
  );
