import type { UiHtmlProps, UiBreadcrumbItem, UiDiagramFrameProps } from "./components.ts";
import type { UiTabItem } from "./form-components.ts";

export type UiTemplateTitleStyle = "sans";

export interface UiCollectionPageProps extends UiHtmlProps {
  readonly title?: string;
  readonly description?: string;
  readonly titleStyle?: UiTemplateTitleStyle;
  readonly inlineActions?: boolean;
  readonly badge?: unknown;
  readonly actions?: unknown;
  readonly header?: unknown;
  readonly modes?: unknown;
  readonly tools?: unknown;
  readonly records?: unknown;
  readonly navigation?: unknown;
  readonly emptyMessage?: string;
  readonly children?: unknown;
  readonly testId?: string;
}

export interface UiEntityPageProps extends UiHtmlProps {
  readonly header?: unknown;
  readonly tabs?: unknown;
  readonly document?: unknown;
  readonly properties?: unknown;
  readonly relations?: unknown;
  readonly aside?: unknown;
  readonly asideJumpLabel?: string;
  readonly asideDisclosure?: {
    readonly label: string;
    readonly returnLabel: string;
    readonly renderHeader: (control: import("react").ReactNode) => import("react").ReactNode;
  };
  readonly footer?: unknown;
  readonly children?: unknown;
  readonly testId?: string;
}

export interface UiEntityWorkspaceProps extends UiHtmlProps {
  readonly title?: string;
  readonly titleStyle?: UiTemplateTitleStyle;
  readonly header?: unknown;
  readonly trail?: readonly (UiBreadcrumbItem | string)[];
  readonly badge?: unknown;
  readonly metadata?: unknown;
  readonly description?: string;
  readonly lead?: unknown;
  readonly titleControl?: unknown;
  readonly actions?: unknown;
  readonly tabs?: readonly UiTabItem[];
  readonly activeTab?: string;
  readonly tabsLabel?: string;
  readonly onSelectTab?: (id: string) => void;
  readonly records?: unknown;
  readonly record?: unknown;
  readonly definition?: unknown;
  readonly emptyMessage?: string;
  readonly children?: unknown;
  readonly testId?: string;
}

export interface UiTypeDefinitionProps extends UiHtmlProps {
  readonly title?: string;
  readonly titleStyle?: UiTemplateTitleStyle;
  readonly trail?: readonly (UiBreadcrumbItem | string)[];
  readonly badge?: unknown;
  readonly metadata?: unknown;
  readonly actions?: unknown;
  readonly header?: unknown;
  readonly about?: string;
  readonly aboutContent?: unknown;
  readonly fieldsTitle?: string;
  readonly fields?: unknown;
  readonly relationsTitle?: string;
  readonly relations?: unknown;
  readonly schemaDiagram?: string;
  readonly onActivate?: UiDiagramFrameProps["onActivate"];
  readonly schemaTitle?: string;
  readonly sourceTitle?: string;
  readonly source?: unknown;
  readonly children?: unknown;
  readonly testId?: string;
}

export interface UiSchemaViewProps extends UiHtmlProps {
  readonly record?: unknown;
  readonly about?: unknown;
  readonly aboutTitle?: string;
  readonly fieldsTitle?: string;
  readonly fields?: unknown;
  readonly relationsTitle?: string;
  readonly relations?: unknown;
  readonly diagram?: string;
  readonly diagramTitle?: string;
  readonly diagramFormat?: string;
  readonly onActivate?: UiDiagramFrameProps["onActivate"];
  readonly diagramEngines?: UiDiagramFrameProps["engines"];
  readonly diagramDefaultEngine?: UiDiagramFrameProps["defaultEngine"];
  readonly emptyFields?: string;
  readonly children?: unknown;
  readonly testId?: string;
}

export interface UiTypeCatalogProps extends UiHtmlProps {
  readonly title?: string;
  readonly titleStyle?: UiTemplateTitleStyle;
  readonly actions?: unknown;
  readonly header?: unknown;
  readonly settingsHref?: string;
  readonly settingsLabel?: string;
  readonly toolbar?: unknown;
  readonly navigation?: unknown;
  readonly records?: unknown;
  readonly emptyMessage?: string;
  readonly children?: unknown;
  readonly testId?: string;
}
