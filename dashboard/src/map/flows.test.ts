import { describe, expect, it } from "vitest";
import type { Recommendation, Warehouse } from "../api/types";
import { aggregateFlows, inTransit } from "./flows";

const wh = (id: string): Warehouse => ({
  warehouseId: id, name: id, city: "", state: "", latitude: 40, longitude: -100,
  locationType: id.startsWith("HUB") ? "HUB" : "STORE", region: "WEST", hubId: id.startsWith("HUB") ? null : "HUB-W",
  high: 0, medium: 0, low: 0, overstocked: 0, pendingInbound: 0, pendingOutbound: 0,
});

const transfer = (id: string, arrival: string, quantity = 10) =>
  ({ recommendationId: id, sourceWarehouseId: "HUB-W", warehouseId: "ST-16", quantity, totalValue: quantity * 5, expectedArrival: arrival }) as Recommendation;

describe("approved transfers on the map", () => {
  it("keeps only approved transfers that land after the newest data date", () => {
    const moving = inTransit([transfer("a", "2026-01-03"), transfer("b", "2026-01-06")], "2026-01-03T00:00:00.000Z");
    expect(moving.map((t) => t.recommendationId)).toEqual(["b"]);
  });

  it("keeps pending and approved arrows on the same route apart", () => {
    const warehouses = [wh("ST-16"), wh("HUB-W")];
    const flows = [
      ...aggregateFlows([transfer("a", "2026-01-06", 10), transfer("b", "2026-01-06", 5)], warehouses, "pending"),
      ...aggregateFlows([transfer("c", "2026-01-06", 7)], warehouses, "approved"),
    ];
    expect(flows.map((f) => [f.status, f.quantity, f.orders])).toEqual([["pending", 15, 2], ["approved", 7, 1]]);
    expect(new Set(flows.map((f) => f.key)).size).toBe(2);
    expect(flows[0].lines.map((t) => t.recommendationId)).toEqual(["a", "b"]);
  });
});
