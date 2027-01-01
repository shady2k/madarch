import type { ReactNode } from "./runtime.ts";
import type { UiRenderOptions } from "./runtime.ts";
import type { UiHtmlProps } from "./components.ts";

export type UiSpace = 0 | 0.5 | 1 | 1.5 | 2 | 3 | 4 | 5 | 6;

export interface UiSpaceAround {
  readonly top?: UiSpace;
  readonly bottom?: UiSpace;
}

export interface UiStackProps extends UiHtmlProps {
  readonly layout?:
    | "page"
    | "metrics"
    | "filters"
    | "pageContent"
    | "stalePageContent"
    | "fill"
    | "graph"
    | "catalogue"
    | "reading"
    | "text"
    | "contents"
    | "navigation"
    | "steps"
    | "stepCards"
    | "shell";
  readonly unstyled?: boolean;
  readonly row?: boolean;
  readonly grid?: boolean;
  readonly wrap?: boolean;
  readonly align?: "start" | "center" | "end" | "baseline";
  readonly justify?: "start" | "center" | "between" | "end";
  readonly gap?: UiSpace;
  readonly gapX?: UiSpace;
  readonly gapY?: UiSpace;
  readonly space?: UiSpaceAround;
  readonly padding?: { readonly bottom?: UiSpace };
  readonly shrinkable?: boolean;
  readonly full?: boolean;
  readonly fill?: boolean;
  readonly stickyBottom?: boolean;
  readonly anchor?: boolean;
  readonly separated?: boolean;
  readonly children?: ReactNode;
}

export interface UiTextProps extends UiHtmlProps {
  readonly tone?: "default" | "secondary" | "muted";
  readonly muted?: boolean;
  readonly emphasis?: boolean;
  readonly secondary?: boolean;
  readonly small?: boolean;
  readonly size?: "body" | "small" | "meta";
  readonly block?: boolean;
  readonly mono?: boolean;
  readonly breakAll?: boolean;
  readonly breakWords?: boolean;
  readonly grow?: boolean;
  readonly shrinkable?: boolean;
  readonly fixed?: boolean;
  readonly tabular?: boolean;
  readonly pushed?: boolean;
  readonly space?: UiSpaceAround;
  readonly children?: ReactNode;
}

export type UiTypographyVariant =
  | "page-title"
  | "page-heading"
  | "page-headline"
  | "section-title"
  | "small-title"
  | "paragraph"
  | "metadata"
  | "body";

export interface UiTypographyProps extends UiHtmlProps {
  readonly variant?: UiTypographyVariant;
  readonly tone?: "secondary" | "muted";
  readonly small?: boolean;
  readonly narrow?: boolean;
  readonly capitalize?: boolean;
  readonly emphasis?: boolean;
  readonly wrap?: "anywhere";
  readonly path?: string;
  readonly children?: ReactNode;
}

export interface UiInlineMention {
  readonly id: string;
  readonly entityKind: string;
  readonly href: string;
  readonly label: string;
  readonly surface: string;
  readonly occurrence?: number;
}

export interface UiInlineContentProps extends UiHtmlProps {
  readonly source?: string;
  readonly text?: string;
  readonly inline?: boolean;
  readonly as?: "span" | "p" | "div";
  readonly size?: "body" | "small" | "meta" | "inherit";
  readonly mentions?: readonly UiInlineMention[];
  readonly onMentionClick?: (mention: UiInlineMention) => void;
  readonly onActivate?: UiRenderOptions["onActivate"];
  readonly activeFragmentId?: string;
  readonly children?: ReactNode;
}

export interface UiMetadataLineItem {
  readonly id?: string;
  readonly label: string;
  readonly value: ReactNode;
}

export interface UiMetadataLineProps extends UiHtmlProps {
  readonly items?: readonly UiMetadataLineItem[];
  readonly children?: ReactNode;
}

export type UiSyntaxTokenKind = "plain" | "keyword" | "string" | "comment" | "number";

export interface UiSyntaxTokenProps extends UiHtmlProps {
  readonly kind?: UiSyntaxTokenKind;
  readonly fontStyle?: number;
  readonly children?: ReactNode;
}

export interface UiTechnicalTextProps extends UiHtmlProps {
  readonly surface?: boolean;
  readonly inline?: boolean;
  readonly wrap?: boolean;
  readonly children?: ReactNode;
}

export type UiCodeFrameLineTone = "plain" | "highlight" | "added" | "removed";

export interface UiCodeFrameLine {
  readonly text?: string;
  readonly content?: ReactNode;
  readonly number?: number;
  readonly tone?: UiCodeFrameLineTone;
}

export interface UiCodeFrameProps extends UiHtmlProps {
  readonly code?: string;
  readonly source?: string;
  readonly lines?: readonly (string | UiCodeFrameLine)[];
  readonly title?: string;
  readonly language?: string;
  readonly actions?: ReactNode;
  readonly lineNumbers?: boolean;
  readonly startLine?: number;
  readonly copy?: string | boolean;
  readonly wrap?: boolean;
  readonly children?: ReactNode;
}
