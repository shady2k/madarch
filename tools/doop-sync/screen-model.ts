import type { JsonValue } from "./security.ts";

export type Viewport = { width: number; height: number };
export type Box = { x: number; y: number; w: number; h: number };
export type Props = Readonly<Record<string, JsonValue | undefined>>;
export interface Instance {
  componentId: string;
  slot: string;
  props: Props;
  bbox: Box | null;
  children: Instance[];
}
export interface Reference {
  frameId: string;
  revision: string;
  viewport: Viewport;
  instances: Instance[];
}
export interface Action {
  name: string;
  key?: string;
  fill?: string;
  selector?: string;
  role?: "button" | "radio" | "menuitemradio" | "tab" | "link";
  prefix?: boolean;
  optional?: boolean;
  waitFor?: string;
  withinFrame?: string;
}
export interface Fixture {
  id: string;
  route: string;
  frameIds: string[];
  prepare?: { operation: string; input: object }[];
  ready?: string;
  setup?: Action[];
  actions?: Action[];
  anonymous?: boolean;
}
export interface Route {
  screenId: string;
  fixtures: Fixture[];
}
export interface ScreenContract extends Route {
  canvasId: string;
  frames: Reference[];
  components?: { componentId: string; frameId: string; revision: string }[];
}
export type ScreenIndex = Record<string, { fixtures: Fixture[]; frames: Omit<Reference, "instances">[] }>;
export interface Violation {
  check: string;
  path: string;
  expected: JsonValue | undefined;
  actual: JsonValue | undefined;
}
