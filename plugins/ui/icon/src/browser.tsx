import type { ReactElement } from "react";
import type { UiIconProps, UiReactComponentProps } from "@madarch/contract-ui";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  Bot,
  Building2,
  Calendar,
  Check,
  Clock,
  ChevronLeft,
  Copy,
  Pin,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  Columns3,
  Compass,
  createLucideIcon,
  Download,
  FileText,
  Filter,
  Folder,
  FolderGit2,
  Globe,
  History,
  Home,
  Info,
  Layers,
  LayoutGrid,
  Lock,
  Maximize2,
  Menu,
  Minus,
  MoreHorizontal,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  Plug,
  Puzzle,
  RefreshCw,
  Save,
  Search,
  ScrollText,
  Settings,
  SlidersHorizontal,
  SunMoon,
  UserRound,
  X,
  type LucideIcon,
} from "lucide-react";

const DocumentLines = createLucideIcon("document-lines", [
  ["rect", { width: "18", height: "20", x: "3", y: "2", rx: "3", key: "frame" }],
  ["path", { d: "M8 8h8", key: "line-1" }],
  ["path", { d: "M8 12h5", key: "line-2" }],
  ["path", { d: "M8 16h3", key: "line-3" }],
]);

const ICONS: Readonly<Record<string, LucideIcon>> = {
  activity: Activity,
  "alert-triangle": AlertTriangle,
  "arrow-down": ArrowDown,
  "arrow-left": ArrowLeft,
  "arrow-right": ArrowRight,
  "arrow-up": ArrowUp,
  "arrow-up-down": ArrowUpDown,
  "book-open": BookOpen,
  bot: Bot,
  "building-2": Building2,
  calendar: Calendar,
  check: Check,
  clock: Clock,
  "chevron-left": ChevronLeft,
  copy: Copy,
  pin: Pin,
  "chevron-down": ChevronDown,
  "chevron-right": ChevronRight,
  circle: Circle,
  "circle-check": CircleCheck,
  "columns-3": Columns3,
  compass: Compass,
  "document-lines": DocumentLines,
  download: Download,
  "file-text": FileText,
  filter: Filter,
  folder: Folder,
  "folder-git-2": FolderGit2,
  globe: Globe,
  history: History,
  home: Home,
  info: Info,
  layers: Layers,
  "layout-grid": LayoutGrid,
  lock: Lock,
  "maximize-2": Maximize2,
  menu: Menu,
  minus: Minus,
  "more-horizontal": MoreHorizontal,
  package: Package,
  "panel-left-close": PanelLeftClose,
  "panel-left-open": PanelLeftOpen,
  play: Play,
  plus: Plus,
  plug: Plug,
  puzzle: Puzzle,
  "refresh-cw": RefreshCw,
  save: Save,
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
