import type { ReactElement } from "react";
import type { UiIconProps, UiReactComponentProps } from "@madarch/contract-ui";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Building2,
  Check,
  Copy,
  Pin,
  ChevronDown,
  ChevronRight,
  Circle,
  Compass,
  FileText,
  Folder,
  FolderGit2,
  Globe,
  History,
  Home,
  Info,
  LayoutGrid,
  Menu,
  MoreHorizontal,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plug,
  Puzzle,
  RefreshCw,
  Search,
  ScrollText,
  Settings,
  SlidersHorizontal,
  SunMoon,
  UserRound,
  X,
  type LucideIcon,
} from "lucide-react";

const ICONS: Readonly<Record<string, LucideIcon>> = {
  activity: Activity,
  "alert-triangle": AlertTriangle,
  "arrow-left": ArrowLeft,
  "arrow-right": ArrowRight,
  "book-open": BookOpen,
  "building-2": Building2,
  check: Check,
  copy: Copy,
  pin: Pin,
  "chevron-down": ChevronDown,
  "chevron-right": ChevronRight,
  compass: Compass,
  "file-text": FileText,
  folder: Folder,
  "folder-git-2": FolderGit2,
  globe: Globe,
  history: History,
  home: Home,
  info: Info,
  "layout-grid": LayoutGrid,
  menu: Menu,
  "more-horizontal": MoreHorizontal,
  package: Package,
  "panel-left-close": PanelLeftClose,
  "panel-left-open": PanelLeftOpen,
  play: Play,
  plug: Plug,
  puzzle: Puzzle,
  "refresh-cw": RefreshCw,
  search: Search,
  "scroll-text": ScrollText,
  settings: Settings,
  "sliders-horizontal": SlidersHorizontal,
  "sun-moon": SunMoon,
  "user-round": UserRound,
  x: X,
};

export default function IconPlugin({ context, props }: UiReactComponentProps<UiIconProps>): ReactElement {
  const raw = (props ?? context.props ?? { name: "" }) as UiIconProps;
  const Glyph = ICONS[raw.name] ?? Circle;
  const size = raw.size ?? 16;
  const decorative = raw.decorative ?? !raw.label;
  return (
    <Glyph
      size={size}
      className={raw.className}
      data-icon={raw.name}
      data-testid={raw["data-testid"]}
      {...(decorative
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": raw.label, "aria-hidden": raw["aria-hidden"] ?? false })}
    />
  );
}
