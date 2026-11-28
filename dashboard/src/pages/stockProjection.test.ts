import { describe, expect, it } from "vitest";
import { demandFrom, projectStock } from "./stockProjection";

const demand = [
  { date: "2026-01-01", units: 10 },
  { date: "2026-01-02", units: 10 },
  { date: "2026-01-03", units: 10 },
  { date: "2026-01-04", units: 10 },
];

describe("projectStock", () => {
  it("runs stock down by demand, never below zero, and adds deliveries on the day they land", () => {
    const points = projectStock("2025-12-31", 25, demand, [{ expectedDate: "2026-01-04", orderQty: 50 }], []);
    expect(points.map((p) => p.plan)).toEqual([25, 15, 5, 0, 40]);
    expect(points[0].withAction).toBeUndefined();
  });

  it("shows what approving the pending action adds", () => {
    const points = projectStock("2025-12-31", 25, demand, [], [{ expectedArrival: "2026-01-02", quantity: 30 }]);
    expect(points.map((p) => p.plan)).toEqual([25, 15, 5, 0, 0]);
    expect(points.map((p) => p.withAction)).toEqual([25, 15, 35, 25, 15]);
  });
});

describe("demandFrom", () => {
  it("falls back to 28 days of average demand without a forecast", () => {
    const days = demandFrom([], "2025-12-31", 4);
    expect(days).toHaveLength(28);
    expect(days[0]).toEqual({ date: "2026-01-01", units: 4 });
  });
});
