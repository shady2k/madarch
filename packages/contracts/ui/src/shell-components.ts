import type { UiCollectionBinding, UiPageDefinition } from "./page.ts";
import type { UiActiveTab, UiTarget } from "./target.ts";
import type { ReactNode, UiComponentContext } from "./runtime.ts";

export interface UiShellLabels {
  readonly openNavigation?: string;
  readonly showSidebar?: string;
  readonly hideSidebar?: string;
  readonly documentNavigation?: string;
  readonly pages?: string;
  readonly navigation?: string;
  readonly mobileNavigation?: string;
  readonly closeNavigation?: string;
  readonly space?: string;
  readonly allSpaces?: string;
  readonly refresh?: string;
  readonly switchTheme?: string;
  readonly search?: string;
  readonly searchPlaceholder?: string;
}

export interface UiShellProps {
  readonly children?: ReactNode;
  readonly route?: readonly string[];
  readonly activeTarget?: UiTarget;
  readonly activeTab?: UiActiveTab;
  readonly activePage?: { readonly pageId: string; readonly route: readonly string[]; readonly page: UiPageDefinition };
  readonly pageTitles?: Readonly<Record<string, string>>;
  readonly onSelectTab?: (href: string) => void;
  readonly onCloseTab?: (key: string) => void;
  readonly title?: string;
  readonly locale?: string;
  readonly buildSha?: string;
  readonly labels?: UiShellLabels;
  readonly onScrollContainer?: (scroll: UiComponentContext["scroll"]) => void;
}

export interface UiSearchProps {
  readonly query?: string;
  readonly placeholder?: string;
  readonly label?: string;
  readonly limit?: number;
  readonly collections?: Readonly<Record<string, UiCollectionBinding>>;
  readonly glossaryOperation?: string;
  readonly shellSearch?: boolean;
  readonly commandsOpen?: boolean;
  readonly onNavigate?: () => void;
}

export interface UiSpaceSwitcherProps {
  readonly spaces?: readonly string[];
  readonly value?: string;
  readonly selected?: string;
  readonly onChange?: (space: string) => void;
  readonly label?: string;
  readonly allLabel?: string;
}

export interface UiSidebarProps {
  readonly selectedSpace?: string;
  readonly route?: readonly string[];
  readonly activePage?: UiShellProps["activePage"];
  readonly onNavigate?: () => void;
}
