import { useMemo } from "react";
import type { Warehouse } from "../api/types";
import type { Flow } from "./flows";
import { project } from "./geo";
import { layoutRoutes, warehouseObstacles, type Route } from "./layout";

export function TransferFlows({
  flows,
  warehouses,
  active,
  selected,
  onHover,
  onSelect,
}: {
  flows: Flow[];
  /** Every hub and store on the map, so arrows can steer around markers they don't connect. */
  warehouses: Warehouse[];
  active: string | null;
  selected: string | null;
  onHover: (key: string | null) => void;
  onSelect: (key: string) => void;
}) {
  const focus = active ?? selected;
  const paths = useMemo(() => {
    const positioned = warehouses.flatMap((w) => {
      const point = project(w.longitude, w.latitude);
      return point ? [{ warehouseId: w.warehouseId, x: point[0], y: point[1], store: w.locationType === "STORE" }] : [];
    });
    const at = new Map(positioned.map((w) => [w.warehouseId, w]));
    const routes: Route[] = flows.flatMap((flow) => {
      const from = at.get(flow.source.warehouseId);
      const to = at.get(flow.destination.warehouseId);
      return from && to
        ? [{
            key: flow.key,
            fromId: flow.source.warehouseId,
            toId: flow.destination.warehouseId,
            from,
            to,
            startGap: from.store ? 12 : 22,
            endGap: to.store ? 14 : 26,
          }]
        : [];
    });
    return layoutRoutes(routes, warehouseObstacles(positioned));
  }, [flows, warehouses]);
  return (
    <g aria-label="Transfers">
      <defs>
        {(["pending", "approved"] as const).map((status) => (
          <marker key={status} id={`flow-arrow-${status}`} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className={`map-flow-head ${status}`} />
          </marker>
        ))}
      </defs>
      {[...flows].sort((x, y) => (x.status === y.status ? 0 : x.status === "approved" ? 1 : -1)).map((flow) => {
        const d = paths.get(flow.key)?.d;
        if (!d) return null;
        // Every arrow is the same thin line, so routes don't hide each other; units are in the panel and the table.
        const width = focus === flow.key ? 4 : 2;
        const dimmed = focus != null && focus !== flow.key;
        const label = `${flow.status === "approved" ? "Approved, on the way" : "Waiting for approval"}: ${flow.source.warehouseId} (${flow.source.city}) to ${flow.destination.warehouseId} (${flow.destination.city}), ${flow.quantity} units. Show trucks`;
        return (
          <g key={flow.key} style={{ opacity: dimmed ? 0.2 : 1 }}>
            <path d={d} className={`map-flow ${flow.status}`} strokeWidth={width} markerEnd={`url(#flow-arrow-${flow.status})`} />
            {/* A wide invisible stroke on top makes the thin line easy to click and hover. */}
            <path
              d={d}
              className="map-flow-hit"
              role="button"
              tabIndex={0}
              aria-label={label}
              aria-pressed={selected === flow.key}
              onClick={() => onSelect(flow.key)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(flow.key);
                }
              }}
              onMouseEnter={() => onHover(flow.key)}
              onMouseLeave={() => onHover(null)}
            >
              <title>{label.replace(". Show trucks", "")}</title>
            </path>
          </g>
        );
      })}
    </g>
  );
}
