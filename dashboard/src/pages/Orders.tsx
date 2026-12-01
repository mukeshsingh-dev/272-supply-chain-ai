import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api/endpoints";
import { fmt } from "../api/format";
import type { DraftOrder, OrderStatus } from "../api/types";
import { useSession } from "../auth/session";
import { PageHead } from "../components/PageHead";
import { Empty, ErrorState, Loading } from "../components/States";
import { truckId } from "./shipments";

/** Enough lines for every truck in a demo; a truck carries at most a handful of products. */
const SIZE = 500;

const STATUS: Record<OrderStatus, { label: string; chip: string; next?: { to: Exclude<OrderStatus, "NOT_STARTED">; label: string } }> = {
  NOT_STARTED: { label: "Not started", chip: "neutral", next: { to: "IN_TRANSIT", label: "Mark on the way" } },
  IN_TRANSIT: { label: "On the way", chip: "accent", next: { to: "ARRIVED", label: "Mark arrived" } },
  ARRIVED: { label: "Arrived", chip: "low" },
};
const TABS: { id: "" | OrderStatus; label: string }[] = [
  { id: "", label: "All trucks" },
  { id: "NOT_STARTED", label: "Not started" },
  { id: "IN_TRANSIT", label: "On the way" },
  { id: "ARRIVED", label: "Arrived" },
];

const dayFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
/** A timestamp's calendar day in the viewer's time zone (fmt.date reads the UTC date). */
const localDay = (value: string) => dayFormat.format(new Date(value));

/** One truck: the order's lines share a route, dates and status. */
interface Truck {
  orderId: string;
  lines: DraftOrder[];
  first: DraftOrder;
  units: number;
  value: number;
  freight: number;
}

function trucks(lines: DraftOrder[]): Truck[] {
  const byOrder = new Map<string, DraftOrder[]>();
  for (const line of lines) byOrder.set(line.orderId, [...(byOrder.get(line.orderId) ?? []), line]);
  return [...byOrder.entries()].map(([orderId, group]) => ({
    orderId,
    lines: group,
    first: group[0],
    units: group.reduce((sum, line) => sum + line.quantity, 0),
    value: group.reduce((sum, line) => sum + line.totalValue, 0),
    freight: group.reduce((sum, line) => sum + (line.freightCost ?? 0), 0),
  }));
}

export function Orders() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get("status") ?? "") as "" | OrderStatus;
  const session = useSession();
  const canTrack = session.has("PLANNER", "SUPPLY_MANAGER", "ADMIN");
  const client = useQueryClient();
  const locations = useQuery({ queryKey: ["warehouses"], queryFn: ({ signal }) => api.warehouses(signal) });
  const city = (id: string | null | undefined) => (locations.data ?? []).find((w) => w.warehouseId === id)?.city ?? id ?? "";
  const orders = useQuery({
    queryKey: ["orders", "TRANSFER"],
    queryFn: ({ signal }) => api.orders({ kind: "TRANSFER", page: 0, size: SIZE }, signal),
  });
  const advance = useMutation({
    mutationFn: ({ orderId, to }: { orderId: string; to: Exclude<OrderStatus, "NOT_STARTED"> }) => api.advanceOrder(orderId, to),
    onSettled: () => client.invalidateQueries({ queryKey: ["orders"] }),
  });

  const [search, setSearch] = useState("");
  const all = trucks(orders.data?.items ?? []);
  const needle = search.trim().toUpperCase();
  const matches = (truck: Truck) =>
    !needle ||
    [
      truck.orderId,
      truckId({ shipmentId: truck.first.shipmentId ?? null, recommendationId: truck.first.recommendationId }),
      truck.first.sourceWarehouseId ?? "",
      truck.first.warehouseId,
      city(truck.first.sourceWarehouseId),
      city(truck.first.warehouseId),
    ].some((text) => text.toUpperCase().includes(needle));
  const shown = all.filter((truck) => (!tab || truck.first.status === tab) && matches(truck));
  const count = (status: OrderStatus) => all.filter((truck) => truck.first.status === status).length;

  return (
    <>
      <PageHead eyebrow="Created by approvals" title="Truck orders">
        Each approved truck becomes a transfer order from a hub to a store. A truck loads on the day it is approved, leaves the next day and
        moves to Arrived on its arrival date. Planners can mark it sooner.
      </PageHead>
      <div className="btn-row" role="tablist" aria-label="Truck status">
        {TABS.map((t) => (
          <button
            key={t.id || "all"}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`btn${tab === t.id ? " primary" : ""}`}
            onClick={() => setParams(t.id ? { status: t.id } : {}, { replace: true })}
          >
            {t.label}
            {orders.data && <span style={{ opacity: 0.75 }}> · {t.id ? count(t.id) : all.length}</span>}
          </button>
        ))}
      </div>
      <label className="field" style={{ maxWidth: 420, margin: "12px 0" }}>
        <span>Search</span>
        <input
          type="search"
          className="input"
          placeholder="DTO-000002, TRK-1F9E1F, ST-18 or Phoenix"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      {advance.error && (
        <div className="notice error" role="alert">
          {advance.error instanceof Error ? advance.error.message : "The truck could not be updated."}
        </div>
      )}
      {orders.isLoading && <Loading />}
      {orders.error && <ErrorState error={orders.error} retry={() => void orders.refetch()} />}
      {orders.data && shown.length === 0 && (
        <Empty title={all.length === 0 ? "No truck orders yet" : "No trucks match"}>
          {all.length === 0
            ? "Approve a truck in Approvals and its order appears here."
            : needle
              ? `Nothing matches "${search.trim()}". Search by order (DTO-…), truck (TRK-…), hub, store or city.`
              : "Pick another status to see the other trucks."}
        </Empty>
      )}
      {shown.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Route</th>
                <th>Products</th>
                <th className="num">Units</th>
                <th className="num">Value</th>
                <th>Leaves</th>
                <th>Arrives</th>
                <th>Status</th>
                {canTrack && <th aria-label="Update" />}
              </tr>
            </thead>
            <tbody>
              {shown.map((truck) => {
                const { first } = truck;
                const status = STATUS[first.status] ?? STATUS.NOT_STARTED;
                const busy = advance.isPending && advance.variables?.orderId === truck.orderId;
                return (
                  <tr key={truck.orderId}>
                    <td>
                      <div className="mono cell-title">{truck.orderId}</div>
                      <div className="cell-sub mono">Truck {truckId({ shipmentId: first.shipmentId ?? null, recommendationId: first.recommendationId })}</div>
                      <div className="cell-sub">
                        Approved by {first.createdBy} · {fmt.time(first.createdAt)}
                      </div>
                    </td>
                    <td>
                      <div className="cell-title mono">
                        {first.sourceWarehouseId} → {first.warehouseId}
                      </div>
                      <div className="cell-sub">
                        {city(first.sourceWarehouseId)} → {city(first.warehouseId)}
                      </div>
                      {first.distanceMiles != null && (
                        <div className="cell-sub">
                          {fmt.int(Math.round(first.distanceMiles))} miles · {first.leadDays} days by truck
                        </div>
                      )}
                    </td>
                    <td>
                      <details>
                        <summary>
                          {truck.lines.length} product{truck.lines.length === 1 ? "" : "s"}
                        </summary>
                        <ul className="cell-sub" style={{ margin: "4px 0 0", paddingLeft: 16 }}>
                          {truck.lines.map((line) => (
                            <li key={line.lineNo ?? line.sku}>
                              {line.productName} <span className="mono">· {fmt.int(line.quantity)}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    </td>
                    <td className="num">{fmt.int(truck.units)}</td>
                    <td className="num">
                      <div>{fmt.money(truck.value)}</div>
                      <div className="cell-sub" style={{ whiteSpace: "nowrap" }}>freight {fmt.money(truck.freight)}</div>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>{first.startedAt ? localDay(first.startedAt) : fmt.date(first.leavesOn)}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{fmt.date(first.expectedArrival)}</td>
                    <td>
                      <span className={`chip ${status.chip}`}>{status.label}</span>
                      {first.arrivedAt ? (
                        <div className="cell-sub">marked {fmt.time(first.arrivedAt)}</div>
                      ) : first.startedAt ? (
                        <div className="cell-sub">left {fmt.time(first.startedAt)}</div>
                      ) : null}
                    </td>
                    {canTrack && (
                      <td>
                        {status.next && (
                          <button
                            type="button"
                            className="btn small"
                            disabled={busy}
                            onClick={() => advance.mutate({ orderId: truck.orderId, to: status.next!.to })}
                          >
                            {busy ? "Saving…" : status.next.label}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
