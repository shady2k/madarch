import { z } from "zod";
import type { JsonValue } from "./security.ts";

const ROUTE_ORIGIN = "http://127.0.0.1:1";
const ROUTE_PLACEHOLDER_RE = /\{[A-Za-z0-9_-]+\}/g;
const SCREEN_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

function isValidScreenRoute(route: string): boolean {
  if (!route.startsWith("/") || route.startsWith("//")) return false;
  const substituted = route.replace(ROUTE_PLACEHOLDER_RE, "placeholder");
  if (/[{}]/.test(substituted)) return false;
  try {
    return new URL(substituted, ROUTE_ORIGIN).origin === ROUTE_ORIGIN;
  } catch {
    return false;
  }
}

export const screenIdSchema = z
  .string()
  .regex(SCREEN_ID_RE)
  .refine((value) => value !== "index", "Reserved screen ID");

export const actionRoleSchema = z.enum(["button", "radio", "menuitemradio", "tab", "link"]);

export const actionSchema = z
  .object({
    name: z.string().min(1),
    key: z.string().optional(),
    fill: z.string().optional(),
    selector: z.string().optional(),
    role: actionRoleSchema.optional(),
    prefix: z.boolean().optional(),
    optional: z.boolean().optional(),
    waitFor: z.string().optional(),
    withinFrame: z.string().optional(),
  })
  .strict();

export const fixturePrepareSchema = z
  .object({
    operation: z.string().min(1),
    input: z.custom<object>((value) => typeof value === "object" && value !== null && !Array.isArray(value)),
  })
  .strict();

export const viewportWidthSchema = z.number().int().positive();

const geometryBase = {
  label: z.string().min(1).optional(),
  viewports: z.array(viewportWidthSchema).min(1).optional(),
  tolerance: z.number().nonnegative().optional(),
};

export const geometryInvariantSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("visible"),
      selector: z.string().min(1),
      minWidth: z.number().nonnegative().optional(),
      minHeight: z.number().nonnegative().optional(),
      ...geometryBase,
    })
    .strict(),
  z
    .object({
      kind: z.literal("position"),
      selector: z.string().min(1),
      relativeTo: z.string().min(1),
      relation: z.enum(["right-of", "left-of", "below", "above"]),
      ...geometryBase,
    })
    .strict(),
  z
    .object({
      kind: z.literal("columns"),
      container: z.string().min(1),
      item: z.string().min(1),
      expected: z.number().int().positive(),
      minItems: z.number().int().positive().optional(),
      ...geometryBase,
    })
    .strict(),
  z
    .object({
      kind: z.literal("direction"),
      container: z.string().min(1),
      item: z.string().min(1),
      expected: z.enum(["row", "column"]),
      minItems: z.number().int().positive().optional(),
      ...geometryBase,
    })
    .strict(),
  z
    .object({
      kind: z.literal("order"),
      selectors: z.array(z.string().min(1)).min(2),
      axis: z.enum(["x", "y"]),
      ...geometryBase,
    })
    .strict(),
  z
    .object({
      kind: z.literal("no-overlap"),
      selectors: z.array(z.string().min(1)).min(2),
      ...geometryBase,
    })
    .strict(),
  z
    .object({
      kind: z.literal("no-overflow"),
      selector: z.string().min(1).optional(),
      ...geometryBase,
    })
    .strict(),
]);

export const htmlFixtureRefSchema = z
  .object({
    frameId: screenIdSchema,
    viewport: z.object({ width: viewportWidthSchema, height: viewportWidthSchema }).strict(),
    route: z.string().min(1).refine(isValidScreenRoute, "Route must be a valid root-relative URL or {id} template"),
    state: z.string().min(1),
    theme: z.enum(["light", "dark"]).optional(),
    status: z.enum(["approved", "done", "review", "draft"]).optional(),
    path: z.string().min(1),
  })
  .strict();

export const fixtureSchema = z
  .object({
    id: z.string().min(1),
    state: z.string().min(1).optional(),
    route: z.string().min(1).refine(isValidScreenRoute, "Route must be a valid root-relative URL or {id} template"),
    frameIds: z.array(screenIdSchema),
    htmlFixtures: z.array(htmlFixtureRefSchema).optional(),
    prepare: z.array(fixturePrepareSchema).optional(),
    ready: z.string().optional(),
    setup: z.array(actionSchema).optional(),
    actions: z.array(actionSchema).optional(),
    geometry: z.array(geometryInvariantSchema).optional(),
    anonymous: z.boolean().optional(),
  })
  .strict();

export const routeSchema = z
  .object({
    screenId: screenIdSchema,
    fixtures: z.array(fixtureSchema),
  })
  .strict();

export const routesSchema = z.array(routeSchema);

export type Viewport = { width: number; height: number };
export type Box = { x: number; y: number; w: number; h: number };
export type BoxDelta = { dx: number; dy: number; dw: number; dh: number };
export type GeometryInvariant = z.infer<typeof geometryInvariantSchema>;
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
export type Action = z.infer<typeof actionSchema>;
export type HtmlFixtureRef = z.infer<typeof htmlFixtureRefSchema>;
export type Fixture = z.infer<typeof fixtureSchema>;
export type Route = z.infer<typeof routeSchema>;
export interface ScreenContract extends Route {
  canvasId: string;
  frames: Reference[];
  components?: { componentId: string; frameId: string; revision: string }[];
}
export type ScreenIndex = Record<string, { fixtures: Fixture[]; frames: Omit<Reference, "instances">[] }>;
export interface Violation {
  frameId?: string;
  check: string;
  path: string;
  expected: JsonValue | undefined;
  actual: JsonValue | undefined;
}
