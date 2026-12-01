// Approvals inbox: lists reorder and transfer recommendations as cards (one per truck shipment),
// with view, type, location and sort filters kept in the URL, and lets planners and supply managers
// approve or reject them one at a time or in bulk. The server enforces the same rules.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api/endpoints";
import { fmt } from "../api/format";
import type { InboxSort } from "../api/endpoints";
import type { RecommendationKind } from "../api/types";
import { useSession } from "../auth/session";
import { PageHead } from "../components/PageHead";
import { Pager } from "../components/Pager";
import { Empty, ErrorState, Loading } from "../components/States";
import { WarehouseSelect } from "../components/WarehouseSelect";
import { RecommendationCard } from "./RecommendationCard";
import { BulkBar } from "./BulkBar";
import { canDecide, groupShipments } from "./shipments";

const SIZE = 20;

const SORTS: { id: InboxSort; label: string }[] = [
  { id: "urgency", label: "Most urgent first" },
  { id: "value", label: "Highest value first" },
  { id: "stockout", label: "Earliest stockout first" },
];

// Each view maps to the recommendation statuses the API filters on.
const VIEWS = [
  { id: "open", label: "Waiting", status: "PENDING_REVIEW,PENDING_MANAGER" },
  { id: "manager", label: "Waiting for manager", status: "PENDING_MANAGER" },
  { id: "decided", label: "Decided", status: "APPROVED,REJECTED" },
];

/** The Approvals page. */
export function Approvals() {
  const session = useSession();
  const [params, setParams] = useSearchParams();
  const view = VIEWS.find((v) => v.id === params.get("view")) ?? VIEWS[0];
  const kind = (params.get("kind") ?? "") as RecommendationKind | "";
  const warehouseId = params.get("warehouseId") ?? "";
  const page = Number(params.get("page") ?? 0);
  const sort = (SORTS.find((s) => s.id === params.get("sort")) ?? SORTS[0]).id;

  // Writes filter changes to the URL (replacing history), dropping empty values to keep links short.
  function update(next: Record<string, string | null>) {
    const merged = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      if (value === null || value === "") merged.delete(key);
      else merged.set(key, value);
    }
    setParams(merged, { replace: true });
  }

  const settings = useQuery({ queryKey: ["settings"], queryFn: ({ signal }) => api.settings(signal) });
  // Planner approval limit, used only for wording here; the API applies the real limit.
  const limit = settings.data?.find((s) => s.key === "planner_limit_usd")?.value ?? 10000;
  const recs = useQuery({
    queryKey: ["recommendations", view.status, kind, warehouseId, sort, page],
    queryFn: ({ signal }) => api.recommendations({ status: view.status, kind, warehouseId, sort, page, size: SIZE }, signal),
    placeholderData: keepPreviousData,
  });

  const who = { planner: session.has("PLANNER"), manager: session.has("SUPPLY_MANAGER"), username: session.me?.username };
  const groups = useMemo(() => groupShipments(recs.data?.items ?? []), [recs.data]);
  // Only cards this user may decide can be ticked, e.g. a manager cannot pick an order they endorsed.
  const eligible = groups.filter((lines) => canDecide(lines[0], who)).map((lines) => lines[0].recommendationId);
  const [pickedRaw, setPicked] = useState<Set<string>>(() => new Set());
  // Drop picks that are no longer on this page or no longer decidable after a refetch.
  const picked = new Set(eligible.filter((id) => pickedRaw.has(id)));
  const togglePick = (id: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const intro = session.has("SUPPLY_MANAGER")
    ? "You can approve any order and change quantities. Orders you endorsed need someone else."
    : session.has("PLANNER")
      ? `You can approve orders up to ${fmt.money(limit)}. Larger ones are endorsed and sent to a supply manager.`
      : "Read only. Planners and supply managers make these decisions.";

  return (
    <>
      <PageHead eyebrow="Reorders and transfers" title="Approvals">
        {intro}
      </PageHead>
      <div className="panel filters">
        <div className="segmented" role="tablist" aria-label="Approval views">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={v.id === view.id}
              className="btn"
              onClick={() => update({ view: v.id, page: null })}
            >
              {v.label}
            </button>
          ))}
        </div>
        <label className="field">
          <span>Type</span>
          <select id="filter-kind" className="input" value={kind} onChange={(e) => update({ kind: e.target.value, page: null })}>
            <option value="">Reorders and transfers</option>
            <option value="REORDER">Reorders</option>
            <option value="TRANSFER">Transfers</option>
          </select>
        </label>
        <label className="field">
          <span>Location</span>
          <WarehouseSelect id="filter-approval-warehouse" value={warehouseId} onChange={(id) => update({ warehouseId: id, page: null })} />
        </label>
        <label className="field">
          <span>Sort by</span>
          <select id="filter-sort" className="input" value={sort} onChange={(e) => update({ sort: e.target.value === SORTS[0].id ? null : e.target.value, page: null })}>
            {SORTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {recs.isLoading && <Loading />}
      {recs.error && <ErrorState error={recs.error} retry={() => void recs.refetch()} />}
      {recs.data && recs.data.items.length === 0 && (
        <Empty title={view.id === "decided" ? "Nothing decided yet" : "Nothing waiting"}>
          {view.id === "decided" ? "Approved and rejected items appear here." : "Run optimization to create new recommendations."}
        </Empty>
      )}
      {recs.data && recs.data.items.length > 0 && (
        <>
          <BulkBar
            groups={groups}
            eligible={eligible}
            picked={picked}
            onPickAll={(all) => setPicked(all ? new Set(eligible) : new Set())}
            onDone={() => setPicked(new Set())}
            note={who.manager ? undefined : `Orders above ${fmt.money(limit)} are endorsed for a supply manager instead of approved.`}
          />
          <div className="rec-list" style={{ opacity: recs.isPlaceholderData ? 0.6 : 1 }}>
            {groups.map((lines) => {
              const id = lines[0].recommendationId;
              const pickable = eligible.includes(id);
              return (
                <RecommendationCard
                  // The version in the key remounts the card when the server copy changes.
                  key={`${id}-${lines[0].version}`}
                  rec={lines[0]}
                  lines={lines}
                  plannerLimit={limit}
                  picked={picked.has(id)}
                  onPick={pickable ? () => togglePick(id) : undefined}
                />
              );
            })}
          </div>
          <Pager page={page} size={SIZE} total={recs.data.total} onPage={(next) => update({ page: String(next) })} />
        </>
      )}
    </>
  );
}
