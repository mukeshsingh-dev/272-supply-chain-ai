import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/endpoints";
import { fmt } from "../api/format";
import { RiskChip } from "../components/RiskChip";
import type { RiskDetail } from "../api/types";
import { Empty, ErrorState, Loading } from "../components/States";
import { ForecastChart } from "./ForecastChart";
import { RecommendationCard } from "./RecommendationCard";
import { groupShipments } from "./shipments";
import { StockChart } from "./StockChart";
import { demandFrom, projectStock } from "./stockProjection";

export function RiskDrawer({ sku, warehouseId, onClose }: { sku: string; warehouseId: string; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const detail = useQuery({
    queryKey: ["risk", sku, warehouseId],
    queryFn: ({ signal }) => api.risk(sku, warehouseId, signal),
  });
  const series = useQuery({
    queryKey: ["series", sku, warehouseId],
    queryFn: ({ signal }) => api.series(sku, warehouseId, 120, signal),
  });

  // The pending truck or reorder that would refill this product here, shown as a card that can be decided in place.
  const pending = useQuery({
    queryKey: ["recommendations", "drawer", sku, warehouseId],
    queryFn: ({ signal }) =>
      api.recommendations({ status: "PENDING_REVIEW,PENDING_MANAGER", sku, warehouseId, page: 0, size: 20 }, signal),
  });
  const settings = useQuery({ queryKey: ["settings"], queryFn: ({ signal }) => api.settings(signal) });
  const limit = settings.data?.find((s) => s.key === "planner_limit_usd")?.value ?? 10000;
  const cards = groupShipments(pending.data?.items ?? []).filter((lines) =>
    lines.some((line) => line.sku === sku && line.warehouseId === warehouseId),
  );
  const inbound = cards.flat().filter((line) => line.sku === sku && line.warehouseId === warehouseId);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const d = detail.data;
  const start = series.data?.data.history.at(-1)?.date;
  const points =
    d && start && series.data
      ? projectStock(start, d.risk.onHand, demandFrom(series.data.data.forecast, start, d.risk.meanDailyDemand), d.openOrders, inbound)
      : null;
  const arrivals = [
    ...(d?.openOrders ?? []).map((po) => ({ date: po.expectedDate, label: `PO ${po.poId}` })),
    ...inbound.map((line) => ({ date: line.expectedArrival, label: line.kind === "TRANSFER" ? "Truck lands" : "Reorder lands" })),
  ];
  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="risk-drawer-title">
        <div className="drawer-head">
          <div style={{ minWidth: 0 }}>
            <div className="eyebrow mono">
              {sku} · {warehouseId}
            </div>
            <h2 id="risk-drawer-title">{d?.product.name ?? sku}</h2>
            {d && (
              <div className="btn-row" style={{ marginTop: 6 }}>
                <RiskChip level={d.risk.riskLevel} />
                {d.risk.overstocked && <span className="chip over">Overstock</span>}
                <span className="chip neutral">{d.product.categoryName}</span>
              </div>
            )}
          </div>
          <button ref={closeRef} type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>

        <section className="panel">
          <div className="panel-head">
            <h3>When does it run out?</h3>
            {d?.risk.projectedStockoutDate && <span className="chip high">Runs out {fmt.date(d.risk.projectedStockoutDate)}</span>}
          </div>
          {(detail.isLoading || series.isLoading) && <Loading label="Projecting stock" />}
          {points && d && <StockChart points={points} risk={d.risk} arrivals={arrivals} />}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h3>Suggested action</h3>
          </div>
          {pending.isLoading && <Loading label="Loading suggestions" />}
          {pending.error && <ErrorState error={pending.error} retry={() => void pending.refetch()} />}
          {pending.data && cards.length === 0 && <p className="muted" style={{ margin: 0 }}>{noActionReason(d)}</p>}
          <div className="rec-list">
            {cards.map((lines) => (
              <div key={`${lines[0].recommendationId}-${lines[0].version}`} style={{ display: "grid", gap: 6 }}>
                <Link to={`/approvals?warehouseId=${encodeURIComponent(warehouseId)}`} onClick={onClose}>
                  Open this truck in Approvals →
                </Link>
                <RecommendationCard rec={lines[0]} lines={lines} plannerLimit={limit} />
              </div>
            ))}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h3>Demand: history, backtest and forecast</h3>
            {series.data?.forecastAvailable && series.data.data.forecast[0] && (
              <span className="chip accent mono">{series.data.data.forecast[0].model_version}</span>
            )}
          </div>
          {series.isLoading && <Loading label="Loading demand" />}
          {series.error && <ErrorState error={series.error} retry={() => void series.refetch()} />}
          {series.data && !series.data.forecastAvailable && (
            <div className="notice" role="status" style={{ marginBottom: 10 }}>
              The forecast service is unavailable right now, so only sales history is shown. {series.data.reason}
            </div>
          )}
          {series.data && <ForecastChart series={series.data.data} />}
        </section>

        {detail.isLoading && <Loading />}
        {detail.error && <ErrorState error={detail.error} retry={() => void detail.refetch()} />}
        {d && (
          <>
            <section className="panel">
              <h3 style={{ marginBottom: 10 }}>Position</h3>
              <dl className="dl">
                <div><dt>On hand</dt><dd className="num">{fmt.int(d.risk.onHand)}</dd></div>
                <div><dt>On order</dt><dd className="num">{fmt.int(d.risk.onOrder)}</dd></div>
                <div><dt>Daily demand</dt><dd className="num">{d.risk.meanDailyDemand.toFixed(1)} ± {d.risk.sdDailyDemand.toFixed(1)}</dd></div>
                <div><dt>Days of cover</dt><dd className="num">{d.risk.daysOfCover ?? "beyond horizon"}</dd></div>
                <div><dt>Projected stockout</dt><dd>{fmt.date(d.risk.projectedStockoutDate)}</dd></div>
                <div><dt>Supplier lead time</dt><dd className="num">{d.risk.leadTimeDays.toFixed(1)} days</dd></div>
                <div><dt>Safety stock</dt><dd className="num">{fmt.int(d.risk.safetyStock)}</dd></div>
                <div><dt>Reorder point</dt><dd className="num">{fmt.int(d.risk.reorderPoint)}</dd></div>
              </dl>
            </section>

            <section className="panel">
              <h3 style={{ marginBottom: 10 }}>Supplier and product</h3>
              <dl className="dl">
                <div><dt>Supplier</dt><dd>{d.product.supplierName} <span className="muted mono">{d.product.supplierId}</span></dd></div>
                <div><dt>Region</dt><dd>{d.product.region}</dd></div>
                <div><dt>On-time rate</dt><dd className="num">{fmt.pct(d.product.onTimeRate, 0)}</dd></div>
                <div><dt>Unit cost</dt><dd className="num">{fmt.cents(d.product.unitCost)}</dd></div>
                <div><dt>Case pack</dt><dd className="num">{d.product.casePack}</dd></div>
                <div><dt>Shelf life</dt><dd>{d.product.shelfLifeDays ? `${d.product.shelfLifeDays} days` : "none"}</dd></div>
              </dl>
            </section>
            <section className="panel">
              <h3 style={{ marginBottom: 10 }}>Open purchase orders</h3>
              {d.openOrders.length === 0 ? (
                <Empty title="No open purchase orders" />
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr><th>PO</th><th className="num">Units</th><th>Ordered</th><th>Promised</th><th>Expected</th><th /></tr>
                    </thead>
                    <tbody>
                      {d.openOrders.map((po) => (
                        <tr key={po.poId}>
                          <td className="mono">{po.poId}</td>
                          <td className="num">{fmt.int(po.orderQty)}</td>
                          <td>{fmt.date(po.orderDate)}</td>
                          <td>{fmt.date(po.promisedDate)}</td>
                          <td>{fmt.date(po.expectedDate)}</td>
                          <td>{po.delayed && <span className="chip high">Delayed</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </aside>
    </>
  );
}

/** Why there is no card: a delivery already on the way covers the quantity, or the product is not at risk. */
function noActionReason(d: RiskDetail | undefined): string {
  if (!d) return "Nothing is waiting for this product here.";
  const late = d.risk.projectedStockoutDate
    ? d.openOrders.filter((po) => po.expectedDate > (d.risk.projectedStockoutDate ?? ""))
    : [];
  if (late.length > 0) {
    const first = late[0];
    const days = Math.round((Date.parse(first.expectedDate) - Date.parse(d.risk.projectedStockoutDate ?? first.expectedDate)) / 86_400_000);
    const what = first.poId.startsWith("SH-") ? "A truck from the hub" : "A supplier delivery";
    return `${what} is already on the way: ${first.poId}, ${fmt.int(first.orderQty)} units, landing ${fmt.date(first.expectedDate)}, ${days} day${days === 1 ? "" : "s"} after it runs out. It covers the quantity needed, so the optimizer planned no extra truck.`;
  }
  if (d.risk.riskLevel === "LOW") return "Stock covers the forecast, so nothing needs to be ordered.";
  if (d.risk.riskLevel === "HIGH")
    return "No truck could be planned: its hub and the hubs near it have no stock of this product to spare above their own safety stock. It stays High until the hub's next supplier delivery.";
  return "Nothing is waiting for this product here. Run optimization to get a truck suggestion.";
}
