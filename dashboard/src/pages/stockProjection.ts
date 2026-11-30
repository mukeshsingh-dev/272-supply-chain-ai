import type { OpenOrder, Recommendation, Risk } from "../api/types";

export interface StockPoint {
  date: string;
  plan: number;
  withAction?: number;
}

const DAY = 86_400_000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);

/**
 * Projects stock day by day: today's on-hand stock, plus deliveries on the day they land, minus that day's
 * forecast demand. "plan" counts open purchase orders only; "withAction" also counts the pending
 * recommendations, so the gap between the two lines is what approving them buys.
 */
export function projectStock(
  start: string,
  onHand: number,
  demand: { date: string; units: number }[],
  openOrders: Pick<OpenOrder, "expectedDate" | "orderQty">[],
  actions: Pick<Recommendation, "expectedArrival" | "quantity">[],
): StockPoint[] {
  const landing = (list: { date: string; units: number }[]) => {
    const byDate = new Map<string, number>();
    for (const { date, units } of list) byDate.set(date.slice(0, 10), (byDate.get(date.slice(0, 10)) ?? 0) + units);
    return byDate;
  };
  const orders = landing(openOrders.map((po) => ({ date: po.expectedDate, units: po.orderQty })));
  const extra = landing(actions.map((a) => ({ date: a.expectedArrival, units: a.quantity })));
  let plan = onHand;
  let withAction = onHand;
  const points: StockPoint[] = [{ date: start.slice(0, 10), plan, ...(actions.length ? { withAction } : {}) }];
  for (const day of demand) {
    const date = day.date.slice(0, 10);
    plan = Math.max(0, plan + (orders.get(date) ?? 0) - day.units);
    withAction = Math.max(0, withAction + (orders.get(date) ?? 0) + (extra.get(date) ?? 0) - day.units);
    points.push({ date, plan: Math.round(plan), ...(actions.length ? { withAction: Math.round(withAction) } : {}) });
  }
  return points;
}

/** Daily demand for the next 28 days: the forecast when there is one, else the average daily demand. */
export function demandFrom(forecast: { date: string; yhat: number }[], start: string, meanDailyDemand: number) {
  if (forecast.length > 0) return forecast.map((f) => ({ date: f.date, units: f.yhat }));
  const first = Date.parse(`${start.slice(0, 10)}T00:00:00Z`);
  return Array.from({ length: 28 }, (_, i) => ({ date: iso(first + (i + 1) * DAY), units: meanDailyDemand }));
}

export const SHELF_HORIZON_DAYS = 28;

export function shelfDays(risk: Pick<Risk, "onHand" | "meanDailyDemand">): number | null {
  if (risk.meanDailyDemand <= 0) return null;
  return Math.max(0, risk.onHand) / risk.meanDailyDemand;
}
