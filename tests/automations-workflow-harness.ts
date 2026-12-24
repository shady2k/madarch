import "./dom.ts";
import { createElement } from "react";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type {
  UiChoiceMenuProps,
  UiComponentContext,
  UiReactComponentProps,
} from "../packages/contracts/ui/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import DefinitionList from "../plugins/ui/definition-list/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
