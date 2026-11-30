import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CATEGORIES, categoryName } from "../api/catalog";
import { api, type RiskSort } from "../api/endpoints";
import { fmt } from "../api/format";
import type { Risk, RiskLevel } from "../api/types";
import { PageHead } from "../components/PageHead";
import { Pager } from "../components/Pager";
import { RiskChip } from "../components/RiskChip";
import { Empty, ErrorState, Loading } from "../components/States";
import { WarehouseSelect } from "../components/WarehouseSelect";
import { useDebounced } from "../hooks";
import { RiskDrawer } from "./RiskDrawer";
import { SHELF_HORIZON_DAYS, shelfDays } from "./stockProjection";

const SIZE = 25;

const SORTS: RiskSort[] = ["urgency", "stockout", "cover", "demand", "onHand", "product", "warehouse"];


/** Days of stock left against the supplier lead time: red when it runs out before a reorder could land. */
export function CoverBar({ risk }: { risk: Pick<Risk, "onHand" | "meanDailyDemand" | "leadTimeDays"> }) {
  const lead = Math.ceil(risk.leadTimeDays);
  const cover = shelfDays(risk);
  const scale = Math.max(lead * 2, 1);
  const width = cover == null ? 100 : Math.min(100, (cover / scale) * 100);
  const tone = cover == null || cover >= lead * 1.5 ? "low" : cover >= lead ? "medium" : "high";
  const text = cover == null || cover >= SHELF_HORIZON_DAYS
    ? `${SHELF_HORIZON_DAYS}+ d left · ${lead} d lead`
    : `${Math.floor(cover)} d left · ${lead} d lead`;
  return (
    <div className="cover" role="img" aria-label={text}>
      <span className="cover-track">
        <span className={`cover-fill ${tone}`} style={{ width: `${Math.max(width, cover === 0 ? 0 : 3)}%` }} />
        <span className="cover-lead" style={{ left: `${Math.min(100, (lead / scale) * 100)}%` }} />
      </span>
      <span className="cover-text mono">{text}</span>
    </div>
  );
}

function SortHeader({
  label,
  sort,
  active,
  onSort,
  numeric,
}: {
  label: string;
  sort: RiskSort;
  active: RiskSort;
  onSort: (sort: RiskSort) => void;
  numeric?: boolean;
}) {
  const on = sort === active;
  return (
    <th className={numeric ? "num" : undefined} aria-sort={on ? (sort === "demand" ? "descending" : "ascending") : "none"}>
      <button type="button" className={`th-sort${on ? " on" : ""}`} onClick={() => onSort(sort)}>
        {label}
        <span aria-hidden="true">{on ? (sort === "demand" ? " ↓" : " ↑") : " ↕"}</span>
      </button>
    </th>
  );
}

export function Risks() {
  const [params, setParams] = useSearchParams();
  const level = (params.get("level") ?? "") as RiskLevel | "";
  const warehouseId = params.get("warehouseId") ?? "";
  const category = params.get("category") ?? "";
  const page = Number(params.get("page") ?? 0);
  const selectedSku = params.get("sku");
  // The opened row's location is kept apart from the Location filter, so opening a row doesn't change the filter.
  const selectedAt = params.get("at") ?? warehouseId;
  const sort = SORTS.find((s) => s === params.get("sort")) ?? "urgency";
  const [search, setSearch] = useState(params.get("search") ?? "");
  const debounced = useDebounced(search);

  function update(next: Record<string, string | null>) {
    const merged = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      if (value === null || value === "") merged.delete(key);
      else merged.set(key, value);
    }
    setParams(merged, { replace: true });
  }

  useEffect(() => {
    if ((params.get("search") ?? "") === debounced) return;
    const merged = new URLSearchParams(params);
    if (debounced) merged.set("search", debounced);
    else merged.delete("search");
    merged.delete("page");
    setParams(merged, { replace: true });
  }, [debounced, params, setParams]);

  const onSort = (next: RiskSort) => update({ sort: next === "urgency" ? null : next, page: null });

  const risks = useQuery({
    queryKey: ["risks", level, warehouseId, category, debounced, sort, page],
    queryFn: ({ signal }) => api.risks({ level, warehouseId, category, search: debounced, sort, page, size: SIZE }, signal),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHead eyebrow="Stockout and overstock risk" title="Risks">
        Every product at every warehouse. The bar shows days of stock left on the shelf, not counting stock still on order; the dark
        tick is the supplier lead time, so a red bar runs out before a reorder could arrive. Click a column to sort.
      </PageHead>
      <div className="panel filters" role="search">
        <label className="field">
          <span>Risk</span>
          <select id="filter-level" className="input" value={level} onChange={(e) => update({ level: e.target.value, page: null })}>
            <option value="">All levels</option>
            <option value="HIGH">High</option>
            <option value="MEDIUM">Medium</option>
            <option value="LOW">Low</option>
          </select>
        </label>
        <label className="field">
          <span>Location</span>
          <WarehouseSelect id="filter-warehouse" value={warehouseId} onChange={(id) => update({ warehouseId: id, page: null })} />
        </label>
        <label className="field">
          <span>Category</span>
          <select id="filter-category" className="input" value={category} onChange={(e) => update({ category: e.target.value, page: null })}>
            <option value="">All categories</option>
            {CATEGORIES.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ flex: "1 1 220px" }}>
          <span>Search</span>
          <input id="filter-search" className="input" type="search" name="search" autoComplete="off" spellCheck={false} placeholder="Product name or SKU…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </div>

      {risks.isLoading && <Loading />}
      {risks.error && <ErrorState error={risks.error} retry={() => void risks.refetch()} />}
      {risks.data && risks.data.items.length === 0 && <Empty title="No products match these filters">Clear a filter to see more.</Empty>}
      {risks.data && risks.data.items.length > 0 && (
        <>
          <div className="table-wrap" style={{ opacity: risks.isPlaceholderData ? 0.6 : 1 }}>
            <table>
              <thead>
                <tr>
                  <SortHeader label="Product" sort="product" active={sort} onSort={onSort} />
                  <SortHeader label="Location" sort="warehouse" active={sort} onSort={onSort} />
                  <SortHeader label="Risk" sort="urgency" active={sort} onSort={onSort} />
                  <SortHeader label="On hand" sort="onHand" active={sort} onSort={onSort} numeric />
                  <SortHeader label="Daily demand" sort="demand" active={sort} onSort={onSort} numeric />
                  <SortHeader label="Stockout" sort="stockout" active={sort} onSort={onSort} />
                  <SortHeader label="Stock left vs lead time" sort="cover" active={sort} onSort={onSort} />
                </tr>
              </thead>
              <tbody>
                {risks.data.items.map((r) => (
                  <tr
                    key={`${r.sku}-${r.warehouseId}`}
                    className="clickable"
                    tabIndex={0}
                    aria-label={`Open ${r.productName} at ${r.warehouseId}`}
                    onClick={() => update({ sku: r.sku, at: r.warehouseId })}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") update({ sku: r.sku, at: r.warehouseId });
                    }}
                  >
                    <td>
                      <div className="cell-title">{r.productName}</div>
                      <div className="cell-sub">
                        <span className="mono">{r.sku}</span> · {categoryName(r.categoryCode)}
                      </div>
                    </td>
                    <td className="mono">{r.warehouseId}</td>
                    <td>
                      <span className="btn-row" style={{ gap: 4 }}>
                        <RiskChip level={r.riskLevel} />
                        {r.overstocked && <span className="chip over">Overstock</span>}
                      </span>
                    </td>
                    <td className="num">{fmt.int(r.onHand)}</td>
                    <td className="num">{r.meanDailyDemand.toFixed(1)}</td>
                    <td>{fmt.date(r.projectedStockoutDate)}</td>
                    <td>
                      <CoverBar risk={r} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} size={SIZE} total={risks.data.total} onPage={(next) => update({ page: String(next) })} />
        </>
      )}
      {selectedSku && selectedAt && (
        <RiskDrawer sku={selectedSku} warehouseId={selectedAt} onClose={() => update({ sku: null, at: null })} />
      )}
    </>
  );
}
