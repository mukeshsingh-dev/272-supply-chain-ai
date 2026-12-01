import type { Warehouse } from "../api/types";
import { arcPath } from "./geo";
import type { LabelSide } from "./layout";

const SEGMENTS: { key: "high" | "medium" | "low"; color: string }[] = [
  { key: "high", color: "var(--high)" },
  { key: "medium", color: "var(--medium)" },
  { key: "low", color: "var(--low)" },
];

export function WarehouseMarker({
  warehouse,
  x,
  y,
  selected,
  onSelect,
  labelSide = "below",
}: {
  warehouse: Warehouse;
  x: number;
  y: number;
  selected: boolean;
  onSelect: () => void;
  /** Where a store's name goes, relative to its dot. */
  labelSide?: LabelSide;
}) {
  const total = warehouse.high + warehouse.medium + warehouse.low || 1;
  const store = warehouse.locationType === "STORE";
  const radius = store ? (selected ? 10 : 8) : selected ? 18 : 15;
  const inner = store ? 0 : radius - 7;
  let angle = 0;
  const label = `${warehouse.name}: ${warehouse.high} high, ${warehouse.medium} medium, ${warehouse.low} low risk`;
  return (
    <g
      className="map-wh"
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={selected}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
    >
      <title>{label}</title>
      <circle className="ring" cx={x} cy={y} r={radius + 2} fill="var(--surface)" stroke={selected ? "var(--ink)" : "var(--line)"} strokeWidth={selected ? 2 : 1} />
      {SEGMENTS.map((segment) => {
        const sweep = (warehouse[segment.key] / total) * Math.PI * 2;
        const d = arcPath(x, y, radius, inner, angle, angle + sweep);
        angle += sweep;
        return d ? <path key={segment.key} d={d} fill={segment.color} /> : null;
      })}
      {store ? (
        <StoreLabel x={x} y={y} radius={radius} side={labelSide} text={warehouse.warehouseId} />
      ) : (
        <text x={x} y={y - radius - 10} textAnchor="middle" className="map-label">
          {warehouse.warehouseId}
        </text>
      )}
    </g>
  );
}

function StoreLabel({ x, y, radius, side, text }: { x: number; y: number; radius: number; side: LabelSide; text: string }) {
  const horizontal = side === "left" || side === "right";
  const lx = side === "right" ? x + radius + 5 : side === "left" ? x - radius - 5 : x;
  const ly = horizontal ? y + 4 : side === "below" ? y + radius + 13 : y - radius - 6;
  const anchor = side === "right" ? "start" : side === "left" ? "end" : "middle";
  return (
    <text x={lx} y={ly} textAnchor={anchor} className="map-label store">
      {text}
    </text>
  );
}
