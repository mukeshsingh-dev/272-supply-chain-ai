import type { Recommendation } from "../api/types";

/** Lines of one shipment arrive next to each other; this folds them into one card per truck. */
export function groupShipments(items: Recommendation[]): Recommendation[][] {
  const groups = new Map<string, Recommendation[]>();
  for (const item of items) {
    const key = item.shipmentId ?? item.recommendationId;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

export interface Decider {
  planner: boolean;
  manager: boolean;
  username: string | undefined;
}

export function decisionBlocker(rec: Recommendation, who: Decider): string | null {
  if (!who.planner && !who.manager) return "Only planners and supply managers can decide.";
  if (rec.status === "PENDING_MANAGER" && !who.manager) return `Endorsed by ${rec.endorsedBy}. Waiting for a supply manager.`;
  if (who.manager && rec.endorsedBy === who.username) return "You endorsed this order, so someone else must give final approval.";
  return null;
}

export function canDecide(rec: Recommendation, who: Decider): boolean {
  const open = rec.status === "PENDING_REVIEW" || rec.status === "PENDING_MANAGER";
  return open && decisionBlocker(rec, who) === null;
}

/** A short, stable name for the truck a transfer travels on, taken from its shipment. */
export function truckId(rec: Pick<Recommendation, "shipmentId" | "recommendationId">): string {
  return `TRK-${(rec.shipmentId ?? rec.recommendationId).replace(/-/g, "").slice(0, 6).toUpperCase()}`;
}
