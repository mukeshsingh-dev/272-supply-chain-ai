import { describe, expect, it } from "vitest";
import { project } from "./geo";
import { layoutRoutes, warehouseObstacles, type Obstacle, type PlacedRoute, type Route } from "./layout";

// Eight spread-out locations and a dense set of long routes between them (the busiest map the layout has had to draw).
const WAREHOUSES: [string, number, number][] = [
  ["WH-01", -118.2437, 34.0522],
  ["WH-02", -122.3321, 47.6062],
  ["WH-03", -87.6298, 41.8781],
  ["WH-04", -96.797, 32.7767],
  ["WH-05", -74.006, 40.7128],
  ["WH-06", -80.1918, 25.7617],
  ["WH-07", -104.9903, 39.7392],
  ["WH-08", -112.074, 33.4484],
];
const PENDING = [
  ["WH-01", "WH-03"], ["WH-01", "WH-07"], ["WH-02", "WH-03"], ["WH-02", "WH-07"], ["WH-03", "WH-05"],
  ["WH-04", "WH-03"], ["WH-04", "WH-05"], ["WH-04", "WH-06"], ["WH-05", "WH-03"], ["WH-06", "WH-05"],
  ["WH-06", "WH-07"], ["WH-07", "WH-03"], ["WH-08", "WH-07"],
];
const APPROVED = [["WH-02", "WH-07"], ["WH-04", "WH-01"], ["WH-04", "WH-07"], ["WH-05", "WH-06"]];

const positioned = WAREHOUSES.map(([warehouseId, lon, lat]) => {
  const [x, y] = project(lon, lat)!;
  return { warehouseId, x, y };
});
const at = new Map(positioned.map((w) => [w.warehouseId, w]));
const route = (status: string, fromId: string, toId: string): Route => ({
  key: `${status}:${fromId}>${toId}`,
  fromId,
  toId,
  from: at.get(fromId)!,
  to: at.get(toId)!,
});

function points(r: PlacedRoute, n = 60) {
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const u = 1 - t;
    return {
      x: u * u * r.start.x + 2 * u * t * r.control.x + t * t * r.end.x,
      y: u * u * r.start.y + 2 * u * t * r.control.y + t * t * r.end.y,
    };
  });
}

/** Checks the two rules: no arrow through another warehouse's ring or label, and no two arrows running together. */
function problems(routes: Route[], placed: Map<string, PlacedRoute>, obstacles: Obstacle[]) {
  const found: string[] = [];
  const byKey = new Map(routes.map((r) => [r.key, r]));
  for (const [key, p] of placed) {
    const r = byKey.get(key)!;
    for (const o of obstacles) {
      if (o.owner === r.fromId || o.owner === r.toId) continue;
      if (points(p).some((q) => Math.hypot(q.x - o.x, q.y - o.y) < o.r)) found.push(`${key} goes through ${o.owner}`);
    }
  }
  const all = [...placed.values()];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = points(all[i]).slice(9, 52);
      const b = points(all[j]);
      const close = a.filter((p) => b.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 6)).length;
      if (close > 6) found.push(`${all[i].key} runs along ${all[j].key}`);
    }
  }
  return found;
}

describe("transfer arrow layout", () => {
  it("draws the live routes without overlaps or arrows through other warehouses", () => {
    const routes = [...PENDING.map(([a, b]) => route("pending", a, b)), ...APPROVED.map(([a, b]) => route("approved", a, b))];
    const obstacles = warehouseObstacles(positioned);
    const placed = layoutRoutes(routes, obstacles);
    expect(placed.size).toBe(routes.length);
    expect(problems(routes, placed, obstacles)).toEqual([]);
  });

  it("separates all four arrows between the same two warehouses", () => {
    const routes = [
      route("pending", "WH-05", "WH-06"),
      route("pending", "WH-06", "WH-05"),
      route("approved", "WH-05", "WH-06"),
      route("approved", "WH-06", "WH-05"),
    ];
    const obstacles = warehouseObstacles(positioned);
    const placed = layoutRoutes(routes, obstacles);
    expect(problems(routes, placed, obstacles)).toEqual([]);
  });

  it("bends around a warehouse that sits on the straight line", () => {
    const a = { warehouseId: "A", x: 100, y: 300 };
    const middle = { warehouseId: "M", x: 400, y: 300 };
    const b = { warehouseId: "B", x: 700, y: 300 };
    const routes: Route[] = [{ key: "A>B", fromId: "A", toId: "B", from: a, to: b }];
    const obstacles = warehouseObstacles([a, middle, b]);
    const placed = layoutRoutes(routes, obstacles);
    expect(problems(routes, placed, obstacles)).toEqual([]);
  });
});
