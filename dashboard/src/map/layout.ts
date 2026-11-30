/**
 * Lays out transfer arrows as quadratic curves so they never run along each other or through a warehouse
 * ring or its label. Crossing another arrow is fine. Each arrow tries a set of bends, on both sides and at
 * several depths, and keeps the one with the fewest collisions; the longest arrows are placed first.
 */

export interface Point {
  x: number;
  y: number;
}

/** A circle an arrow must stay out of: a warehouse ring or its label. */
export interface Obstacle extends Point {
  r: number;
  /** The warehouse it belongs to; arrows may touch their own two warehouses. */
  owner: string;
}

export interface Route {
  key: string;
  fromId: string;
  toId: string;
  from: Point;
  to: Point;
  /** Room to leave at each end: a hub's ring is wider than a store's dot. */
  startGap?: number;
  endGap?: number;
}

export interface PlacedRoute {
  key: string;
  start: Point;
  control: Point;
  end: Point;
  d: string;
}

/** Bends as a share of the arrow's length, gentlest first; positive is to the left of the lower id → higher id. */
const BENDS = [0.16, -0.16, 0.28, -0.28, 0.06, -0.06, 0.4, -0.4, 0.52, -0.52];
const MAX_BEND = 170;
const SAMPLES = 48;
/** Closer than this along most of the way counts as running on top of another arrow. */
const OVERLAP_PX = 9;
/** Leave the ring before the arrow starts, and end with room for the arrowhead. */
const START_GAP = 32;
const END_GAP = 38;

function quad(a: Point, c: Point, b: Point, t: number): Point {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
}

function toward(from: Point, to: Point, distance: number): Point {
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  return { x: from.x + ((to.x - from.x) / length) * distance, y: from.y + ((to.y - from.y) / length) * distance };
}

function controlFor(route: Route, bend: number): Point {
  // Measure the bend from a fixed orientation per warehouse pair, so A→B and B→A share one scale and can't
  // pick the same curve by accident.
  const forward = route.fromId < route.toId;
  const a = forward ? route.from : route.to;
  const b = forward ? route.to : route.from;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  const offset = Math.max(-MAX_BEND, Math.min(MAX_BEND, bend * length));
  return { x: (a.x + b.x) / 2 - (dy / length) * offset, y: (a.y + b.y) / 2 + (dx / length) * offset };
}

function sample(start: Point, control: Point, end: Point): Point[] {
  return Array.from({ length: SAMPLES + 1 }, (_, i) => quad(start, control, end, i / SAMPLES));
}

export function layoutRoutes(routes: Route[], obstacles: Obstacle[]): Map<string, PlacedRoute> {
  const placed = new Map<string, PlacedRoute>();
  const drawn: Point[][] = [];
  const order = [...routes].sort(
    (a, b) => Math.hypot(b.to.x - b.from.x, b.to.y - b.from.y) - Math.hypot(a.to.x - a.from.x, a.to.y - a.from.y) || a.key.localeCompare(b.key),
  );
  for (const route of order) {
    let best: { score: number; placed: PlacedRoute; points: Point[] } | null = null;
    for (const bend of BENDS) {
      const control = controlFor(route, bend);
      const start = toward(route.from, control, route.startGap ?? START_GAP);
      const end = toward(route.to, control, route.endGap ?? END_GAP);
      const points = sample(start, control, end);
      let hits = 0;
      for (const p of points) {
        for (const o of obstacles) {
          if (o.owner !== route.fromId && o.owner !== route.toId && Math.hypot(p.x - o.x, p.y - o.y) < o.r) hits += 1;
        }
      }
      let alongside = 0;
      // Ignore the ends, where arrows from the same warehouse naturally start close together.
      for (const p of points.slice(Math.floor(SAMPLES * 0.15), Math.ceil(SAMPLES * 0.85))) {
        if (drawn.some((other) => other.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < OVERLAP_PX))) alongside += 1;
      }
      // Running alongside another arrow for a stretch is an overlap; touching it at one spot is a crossing.
      const overlap = alongside > 4 ? alongside : 0;
      const score = hits * 1000 + overlap * 50 + Math.abs(bend) * 10;
      if (!best || score < best.score) {
        best = {
          score,
          points,
          placed: {
            key: route.key,
            start,
            control,
            end,
            d: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} Q ${control.x.toFixed(1)} ${control.y.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`,
          },
        };
      }
    }
    if (best) {
      placed.set(route.key, best.placed);
      drawn.push(best.points);
    }
  }
  return placed;
}

/** Each hub blocks its ring and the label under it; a store blocks only its small dot. */
export function warehouseObstacles(warehouses: { warehouseId: string; x: number; y: number; store?: boolean }[]): Obstacle[] {
  return warehouses.flatMap((w) =>
    w.store
      ? [{ owner: w.warehouseId, x: w.x, y: w.y, r: 12 }]
      : [
          { owner: w.warehouseId, x: w.x, y: w.y, r: 24 },
          { owner: w.warehouseId, x: w.x, y: w.y - 34, r: 16 },
        ],
  );
}

export type LabelSide = "left" | "right" | "above" | "below";

/** A store's name goes on the side away from its hub, so it stays clear of the hub's trucks. A few are pinned to avoid a neighbor. */
const PINNED: Record<string, LabelSide> = { Portland: "left", Austin: "left", Washington: "below" };

export function storeLabelSide(city: string, dx: number, dy: number): LabelSide {
  if (PINNED[city]) return PINNED[city];
  const length = Math.hypot(dx, dy) || 1;
  if (Math.abs(dx / length) > 0.6) return dx > 0 ? "right" : "left";
  return dy < 0 ? "above" : "below";
}
