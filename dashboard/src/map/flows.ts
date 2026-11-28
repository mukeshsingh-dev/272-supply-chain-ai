import type { Recommendation, Warehouse } from "../api/types";

/** pending: waiting for a planner or manager. approved: a draft transfer order that has not arrived yet. */
export type FlowStatus = "pending" | "approved";

export interface Flow {
  key: string;
  status: FlowStatus;
  source: Warehouse;
  destination: Warehouse;
  quantity: number;
  orders: number;
  value: number;
  /** The recommendations on this route, one per product per truck. */
  lines: Recommendation[];
}

export function aggregateFlows(transfers: Recommendation[], warehouses: Warehouse[], status: FlowStatus = "pending"): Flow[] {
  const byId = new Map(warehouses.map((w) => [w.warehouseId, w]));
  const flows = new Map<string, Flow>();
  for (const t of transfers) {
    if (!t.sourceWarehouseId) continue;
    const source = byId.get(t.sourceWarehouseId);
    const destination = byId.get(t.warehouseId);
    if (!source || !destination) continue;
    const key = `${status}:${source.warehouseId}>${destination.warehouseId}`;
    const flow = flows.get(key) ?? { key, status, source, destination, quantity: 0, orders: 0, value: 0, lines: [] };
    flow.quantity += t.quantity;
    flow.orders += 1;
    flow.value += t.totalValue;
    flow.lines.push(t);
    flows.set(key, flow);
  }
  return [...flows.values()].sort((a, b) => b.quantity - a.quantity);
}

/** Approved transfers still on the way: they land after the newest data date. */
export function inTransit(approved: Recommendation[], asOfDate: string | null | undefined): Recommendation[] {
  if (!asOfDate) return approved;
  const day = asOfDate.slice(0, 10);
  return approved.filter((t) => t.expectedArrival.slice(0, 10) > day);
}
