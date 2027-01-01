import type { ReactNode } from "./runtime.ts";
import type { UiHtmlProps, UiBreadcrumbItem, UiDiagramFrameProps } from "./components.ts";
import type { UiTabItem } from "./form-components.ts";

export type UiTemplateTitleStyle = "sans";

export interface UiCollectionPageProps extends UiHtmlProps {
  readonly title?: string;
  readonly description?: string;
  readonly titleStyle?: UiTemplateTitleStyle;
  readonly inlineActions?: boolean;
  readonly badge?: ReactNode;
  readonly actions?: ReactNode;
  readonly header?: ReactNode;
  readonly modes?: ReactNode;
  readonly tools?: ReactNode;
  readonly records?: ReactNode;
  readonly navigation?: ReactNode;
  readonly emptyMessage?: string;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiEntityPageProps extends UiHtmlProps {
  readonly header?: ReactNode;
  readonly tabs?: ReactNode;
  readonly document?: ReactNode;
  readonly properties?: ReactNode;
  readonly relations?: ReactNode;
  readonly aside?: ReactNode;
  readonly asideJumpLabel?: string;
  readonly asideDisclosure?: {
    readonly label: string;
    readonly returnLabel: string;
    readonly renderHeader: (control: import("react").ReactNode) => import("react").ReactNode;
  };
  readonly footer?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiEntityWorkspaceProps extends UiHtmlProps {
  readonly title?: string;
  readonly titleStyle?: UiTemplateTitleStyle;
  readonly header?: ReactNode;
  readonly trail?: readonly (UiBreadcrumbItem | string)[];
  readonly badge?: ReactNode;
  readonly metadata?: ReactNode;
  readonly description?: string;
  readonly lead?: ReactNode;
  readonly titleControl?: ReactNode;
  readonly actions?: ReactNode;
  readonly tabs?: readonly UiTabItem[];
  readonly activeTab?: string;
  readonly tabsLabel?: string;
  readonly onSelectTab?: (id: string) => void;
  readonly records?: ReactNode;
  readonly record?: ReactNode;
  readonly definition?: ReactNode;
  readonly emptyMessage?: string;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiTypeDefinitionProps extends UiHtmlProps {
  readonly title?: string;
  readonly titleStyle?: UiTemplateTitleStyle;
  readonly trail?: readonly (UiBreadcrumbItem | string)[];
  readonly badge?: ReactNode;
  readonly metadata?: ReactNode;
  readonly actions?: ReactNode;
  readonly header?: ReactNode;
  readonly about?: string;
  readonly aboutContent?: ReactNode;
  readonly fieldsTitle?: string;
  readonly fields?: ReactNode;
  readonly relationsTitle?: string;
  readonly relations?: ReactNode;
  readonly schemaDiagram?: string;
  readonly onActivate?: UiDiagramFrameProps["onActivate"];
  readonly schemaTitle?: string;
  readonly sourceTitle?: string;
  readonly source?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiSchemaViewProps extends UiHtmlProps {
  readonly record?: ReactNode;
  readonly about?: ReactNode;
  readonly aboutTitle?: string;
  readonly fieldsTitle?: string;
  readonly fields?: ReactNode;
  readonly relationsTitle?: string;
  readonly relations?: ReactNode;
  readonly diagram?: string;
  readonly diagramTitle?: string;
  readonly diagramFormat?: string;
  readonly onActivate?: UiDiagramFrameProps["onActivate"];
  readonly diagramEngines?: UiDiagramFrameProps["engines"];
  readonly diagramDefaultEngine?: UiDiagramFrameProps["defaultEngine"];
  readonly emptyFields?: string;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiTypeCatalogProps extends UiHtmlProps {
  readonly title?: string;
  readonly titleStyle?: UiTemplateTitleStyle;
  readonly actions?: ReactNode;
  readonly header?: ReactNode;
  readonly settingsHref?: string;
  readonly settingsLabel?: string;
  readonly toolbar?: ReactNode;
  readonly navigation?: ReactNode;
  readonly records?: ReactNode;
  readonly emptyMessage?: string;
  readonly children?: ReactNode;
  readonly testId?: string;
}
