import { useQuery } from "@tanstack/react-query";
import { api } from "../api/endpoints";
import type { Warehouse } from "../api/types";

interface Props {
  id: string;
  value: string;
  onChange: (warehouseId: string) => void;
}

const title = (region: string | null) => (region ? region.charAt(0) + region.slice(1).toLowerCase() : "Other");

/** Location filter whose options come from the API: the hubs first, then each hub's stores. */
export function WarehouseSelect({ id, value, onChange }: Props) {
  const warehouses = useQuery({ queryKey: ["warehouses"], queryFn: ({ signal }) => api.warehouses(signal) });
  const all = [...(warehouses.data ?? [])].sort((a, b) => a.warehouseId.localeCompare(b.warehouseId));
  const hubs = all.filter((w) => w.locationType === "HUB");
  const stores = all.filter((w) => w.locationType !== "HUB");
  const option = (w: Warehouse) => (
    <option key={w.warehouseId} value={w.warehouseId}>
      {w.city ? `${w.warehouseId} · ${w.city}` : w.warehouseId}
    </option>
  );
  return (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">All locations</option>
      {hubs.length > 0 && <optgroup label="Hubs">{hubs.map(option)}</optgroup>}
      {hubs.map((hub) => {
        const mine = stores.filter((s) => s.hubId === hub.warehouseId);
        return mine.length > 0 ? (
          <optgroup key={hub.warehouseId} label={`${title(hub.region)} stores`}>
            {mine.map(option)}
          </optgroup>
        ) : null;
      })}
      {stores.filter((s) => !hubs.some((h) => h.warehouseId === s.hubId)).map(option)}
    </select>
  );
}
