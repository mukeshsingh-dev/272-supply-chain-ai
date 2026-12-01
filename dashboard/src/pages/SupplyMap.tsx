// Supply map page: an SVG map of the US with every hub and store, the hub-to-store spokes, and
// arrows for transfer trucks (pending approval or approved and still on the way). A side panel
// shows either the selected location's risk mix and top risks, or the trucks on a selected route.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/endpoints";
import { fmt } from "../api/format";
import type { Warehouse } from "../api/types";
import type { Flow } from "../map/flows";
import { groupShipments, truckId } from "./shipments";
import { PageHead } from "../components/PageHead";
import { RiskChip } from "../components/RiskChip";
import { Empty, ErrorState, Loading } from "../components/States";
import { BORDER_PATH, MAP_HEIGHT, MAP_WIDTH, NATION_PATH, STATE_PATHS, project } from "../map/geo";
import { aggregateFlows, inTransit } from "../map/flows";
import { TransferFlows } from "../map/TransferFlows";
import { WarehouseMarker } from "../map/WarehouseMarker";
import { storeLabelSide } from "../map/layout";

/** Side panel for one hub or store: its role in the network, risk mix, truck counts and top risks. */
function WarehousePanel({ warehouse, all }: { warehouse: Warehouse; all: Warehouse[] }) {
  const hub = all.find((w) => w.warehouseId === warehouse.hubId);
  const stores = all.filter((w) => w.hubId === warehouse.warehouseId);
  // "|| 1" avoids dividing by zero for a location with no assessments yet.
  const total = warehouse.high + warehouse.medium + warehouse.low || 1;
  const risks = useQuery({
    queryKey: ["risks", "warehouse", warehouse.warehouseId],
    queryFn: ({ signal }) => api.risks({ warehouseId: warehouse.warehouseId, page: 0, size: 8 }, signal),
  });
  return (
    <div className="panel" style={{ display: "grid", gap: 12 }}>
      <div>
        <div className="eyebrow">
          {warehouse.warehouseId} · {warehouse.locationType === "HUB" ? "Regional hub" : "Store"}
        </div>
        <h2>{warehouse.name}</h2>
        <p className="muted">
          {warehouse.locationType === "HUB"
            ? `Buys from suppliers and restocks ${stores.length} stores: ${stores.map((s) => s.city).join(", ")}.`
            : `Restocked by truck from ${hub ? `${hub.city} (${hub.warehouseId})` : "its hub"}.`}
        </p>
      </div>
      <div style={{ display: "grid", gap: 6 }}>
        <div className="bar-mix" aria-hidden="true">
          <span className="h" style={{ width: `${(warehouse.high / total) * 100}%` }} />
          <span className="m" style={{ width: `${(warehouse.medium / total) * 100}%` }} />
          <span className="l" style={{ width: `${(warehouse.low / total) * 100}%` }} />
        </div>
        <div className="legend">
          <span><i style={{ background: "var(--high)" }} />{warehouse.high} high</span>
          <span><i style={{ background: "var(--medium)" }} />{warehouse.medium} medium</span>
          <span><i style={{ background: "var(--low)" }} />{warehouse.low} low</span>
          <span><i style={{ background: "var(--over)" }} />{warehouse.overstocked} overstocked</span>
        </div>
      </div>
      <div className="dl">
        <div>
          <dt>Trucks in</dt>
          <dd className="num">{warehouse.pendingInbound}</dd>
        </div>
        <div>
          <dt>Trucks out</dt>
          <dd className="num">{warehouse.pendingOutbound}</dd>
        </div>
      </div>
      <div style={{ display: "grid", gap: 6 }}>
        <h3>Top risks</h3>
        {risks.isLoading && <Loading />}
        {risks.error && <ErrorState error={risks.error} retry={() => void risks.refetch()} />}
        {risks.data && risks.data.items.length === 0 && <Empty title="No assessments for this location" />}
        {risks.data?.items.map((r) => (
          <Link
            key={r.sku}
            to={`/risks?sku=${r.sku}&warehouseId=${r.warehouseId}`}
            style={{ display: "flex", justifyContent: "space-between", alignItems: "start", gap: 8, color: "inherit", textDecoration: "none" }}
          >
            <span style={{ minWidth: 0 }}>
              <span className="cell-title">{r.productName}</span>
              <span className="cell-sub"> · stockout {fmt.date(r.projectedStockoutDate)}</span>
            </span>
            <RiskChip level={r.riskLevel} />
          </Link>
        ))}
        <Link to={`/risks?warehouseId=${warehouse.warehouseId}`}>All risks at {warehouse.warehouseId}</Link>
      </div>
    </div>
  );
}

/** What is moving on one route: each truck, what it carries, how many units and what it is worth. */
function RoutePanel({ flow, onClose }: { flow: Flow; onClose: () => void }) {
  const trucks = groupShipments(flow.lines).sort((a, b) => a[0].expectedArrival.localeCompare(b[0].expectedArrival));
  const approved = flow.status === "approved";
  return (
    <div className="panel" style={{ display: "grid", gap: 12, alignContent: "start" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "start" }}>
        <div>
          <div className="eyebrow">{approved ? "Approved, on the way" : "Waiting for approval"}</div>
          <h2>
            {flow.source.warehouseId} → {flow.destination.warehouseId}
          </h2>
          <p className="muted">
            {flow.source.city} → {flow.destination.city}
          </p>
        </div>
        <button type="button" className="btn small" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="dl">
        <div><dt>Trucks</dt><dd className="num">{trucks.length}</dd></div>
        <div><dt>Products</dt><dd className="num">{flow.lines.length}</dd></div>
        <div><dt>Units</dt><dd className="num">{fmt.int(flow.quantity)}</dd></div>
        <div><dt>Total value</dt><dd className="num">{fmt.money(flow.value)}</dd></div>
      </div>
      {trucks.map((lines) => {
        const first = lines[0];
        const units = lines.reduce((sum, line) => sum + line.quantity, 0);
        const value = lines.reduce((sum, line) => sum + line.totalValue, 0);
        const freight = lines.reduce((sum, line) => sum + (line.freightCost ?? 0), 0);
        return (
          <section key={first.shipmentId ?? first.recommendationId} className="route-truck">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <strong className="mono">Truck {truckId(first)}</strong>
              <span className={`chip ${approved ? "low" : "accent"}`}>Arrives {fmt.date(first.expectedArrival)}</span>
            </div>
            <div className="muted" style={{ fontSize: 13 }}>
              {fmt.int(units)} units · {fmt.money(value)} incl. {fmt.money(freight)} freight
              {approved && first.decidedBy ? ` · approved by ${first.decidedBy}` : ""}
            </div>
            <table>
              <thead>
                <tr><th>Product</th><th className="num">Units</th><th className="num">Value</th></tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.recommendationId}>
                    <td>
                      <div className="cell-title">{line.productName}</div>
                      <div className="cell-sub mono">{line.sku}</div>
                    </td>
                    <td className="num">{fmt.int(line.quantity)}</td>
                    <td className="num">{fmt.money(line.quantity * line.unitCost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
      <Link to={approved ? "/orders" : `/approvals?warehouseId=${flow.destination.warehouseId}`}>
        {approved ? "See the draft orders" : `Decide in Approvals (${flow.destination.warehouseId})`}
      </Link>
    </div>
  );
}

/** The Supply map page. */
export function SupplyMap() {
  const warehouses = useQuery({ queryKey: ["warehouses"], queryFn: ({ signal }) => api.warehouses(signal) });
  const transfers = useQuery({
    queryKey: ["recommendations", "transfers", "open"],
    queryFn: ({ signal }) => api.recommendations({ status: "PENDING_REVIEW,PENDING_MANAGER", kind: "TRANSFER", page: 0, size: 500 }, signal),
  });
  const approved = useQuery({
    queryKey: ["recommendations", "transfers", "approved"],
    queryFn: ({ signal }) => api.recommendations({ status: "APPROVED", kind: "TRANSFER", page: 0, size: 500 }, signal),
  });
  const summary = useQuery({ queryKey: ["summary"], queryFn: ({ signal }) => api.summary(signal) });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showFlows, setShowFlows] = useState(true);
  const [activeFlow, setActiveFlow] = useState<string | null>(null);
  const [selectedFlow, setSelectedFlow] = useState<string | null>(null);

  if (warehouses.isLoading) return <Loading />;
  if (warehouses.error || !warehouses.data) return <ErrorState error={warehouses.error} retry={() => void warehouses.refetch()} />;
  // Approved transfers count as moving only if they land after the latest data date.
  const moving = inTransit(approved.data?.items ?? [], summary.data?.optimization?.asOfDate);
  const flows = [
    ...aggregateFlows(transfers.data?.items ?? [], warehouses.data, "pending"),
    ...aggregateFlows(moving, warehouses.data, "approved"),
  ];
  const route = flows.find((flow) => flow.key === selectedFlow) ?? null;
  // With nothing clicked yet, open on the hub with the most high-risk products.
  const selected =
    warehouses.data.find((w) => w.warehouseId === selectedId) ??
    [...warehouses.data].filter((w) => w.locationType === "HUB").sort((a, b) => b.high - a.high)[0] ??
    warehouses.data[0];

  return (
    <>
      <PageHead
        eyebrow={`${warehouses.data.filter((w) => w.locationType === "HUB").length} regional hubs · ${warehouses.data.filter((w) => w.locationType === "STORE").length} stores`}
        title="Supply map"
      >
        Suppliers ship to the hubs; each hub trucks stock to the stores in its region (thin grey lines). A hub's ring shows its
        risk mix, with the number of high-risk products in the middle; a store's dot shows its own mix. Dashed blue arrows are
        trucks waiting for approval; solid green arrows are approved trucks still on the way. Click an arrow or a row to see what
        each truck carries.
      </PageHead>
      <div className="map-layout">
        <div className="panel">
          <svg className="map-svg" viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`} role="group" aria-label="Map of hubs and stores">
            <g>
              {STATE_PATHS.map((state) => (
                <path key={state.id} d={state.d} className="map-land" />
              ))}
              <path d={BORDER_PATH} className="map-land" fill="none" />
              <path d={NATION_PATH} className="map-nation" />
            </g>
            <g aria-hidden="true">
              {warehouses.data.map((store) => {
                const hub = warehouses.data.find((w) => w.warehouseId === store.hubId);
                const a = hub && project(hub.longitude, hub.latitude);
                const b = project(store.longitude, store.latitude);
                return a && b ? <line key={store.warehouseId} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="map-spoke" /> : null;
              })}
            </g>
            {showFlows && <TransferFlows flows={flows} warehouses={warehouses.data} active={activeFlow} selected={selectedFlow} onHover={setActiveFlow} onSelect={setSelectedFlow} />}
            {/* Stores first, hubs last: SVG paints in order, so hub rings sit on top of nearby store dots. */}
            {[...warehouses.data].sort((a, b) => (a.locationType === b.locationType ? 0 : a.locationType === "HUB" ? 1 : -1)).map((w) => {
              const point = project(w.longitude, w.latitude);
              if (!point) return null;
              const hub = w.hubId ? warehouses.data.find((h) => h.warehouseId === w.hubId) : undefined;
              const hubPoint = hub && project(hub.longitude, hub.latitude);
              // Place the store's label on the side facing away from its hub.
              const labelSide = storeLabelSide(w.city, hubPoint ? point[0] - hubPoint[0] : 0, hubPoint ? point[1] - hubPoint[1] : 1);
              return (
                <WarehouseMarker
                  key={w.warehouseId}
                  warehouse={w}
                  x={point[0]}
                  y={point[1]}
                  selected={selected?.warehouseId === w.warehouseId}
                  labelSide={labelSide}
                  onSelect={() => {
                    setSelectedId(w.warehouseId);
                    setSelectedFlow(null);
                  }}
                />
              );
            })}
          </svg>
          <div className="legend" style={{ justifyContent: "space-between" }}>
            <span style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <span><i style={{ background: "var(--high)" }} />High risk</span>
              <span><i style={{ background: "var(--medium)" }} />Medium</span>
              <span><i style={{ background: "var(--low)" }} />Low</span>
              <span><i className="legend-line spoke" />Hub to its stores</span>
              <span><i className="legend-line pending" />Waiting for approval</span>
              <span><i className="legend-line approved" />Approved, on the way</span>
            </span>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input id="show-flows" type="checkbox" checked={showFlows} onChange={(event) => setShowFlows(event.target.checked)} />
              Show trucks
            </label>
          </div>
          {transfers.error && <ErrorState error={transfers.error} retry={() => void transfers.refetch()} />}
          {approved.error && <ErrorState error={approved.error} retry={() => void approved.refetch()} />}
          {showFlows && flows.length > 0 && (
            <div className="table-wrap" style={{ marginTop: 12 }}>
              <table>
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>From</th>
                    <th>To</th>
                    <th className="num">Products</th>
                    <th className="num">Units</th>
                    <th className="num">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {flows.map((flow) => (
                    <tr
                      key={flow.key}
                      className="clickable"
                      tabIndex={0}
                      aria-label={`Show trucks from ${flow.source.warehouseId} to ${flow.destination.warehouseId}`}
                      onClick={() => setSelectedFlow(flow.key)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") setSelectedFlow(flow.key);
                      }}
                      onMouseEnter={() => setActiveFlow(flow.key)}
                      onMouseLeave={() => setActiveFlow(null)}
                      style={{ background: activeFlow === flow.key || selectedFlow === flow.key ? "var(--accent-soft)" : undefined }}
                    >
                      <td>
                        <span className={`chip ${flow.status === "approved" ? "low" : "accent"}`}>
                          {flow.status === "approved" ? "Approved" : "Waiting"}
                        </span>
                      </td>
                      <td><span className="mono">{flow.source.warehouseId}</span> <span className="muted">{flow.source.city}</span></td>
                      <td><span className="mono">{flow.destination.warehouseId}</span> <span className="muted">{flow.destination.city}</span></td>
                      <td className="num">{flow.orders}</td>
                      <td className="num">{fmt.int(flow.quantity)}</td>
                      <td className="num">{fmt.money(flow.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {showFlows && transfers.data && flows.length === 0 && <Empty title="No trucks waiting or on the way" />}
        </div>
        {route ? <RoutePanel flow={route} onClose={() => setSelectedFlow(null)} /> : selected && <WarehousePanel warehouse={selected} all={warehouses.data} />}
      </div>
    </>
  );
}
