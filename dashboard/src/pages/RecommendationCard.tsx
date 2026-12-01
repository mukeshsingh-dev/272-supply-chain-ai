import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import { fmt } from "../api/format";
import type { Recommendation } from "../api/types";
import { useSession } from "../auth/session";
import { RiskChip } from "../components/RiskChip";
import { useToast } from "../components/toastContext";
import { decisionBlocker, truckId } from "./shipments";

function History({ id }: { id: string }) {
  const detail = useQuery({ queryKey: ["recommendation", id], queryFn: ({ signal }) => api.recommendation(id, signal) });
  if (detail.isLoading) return <p className="muted">Loading history…</p>;
  if (detail.error) return <p className="muted">History unavailable.</p>;
  const events = detail.data?.data.events ?? [];
  if (events.length === 0) return <p className="muted">No decisions yet.</p>;
  return (
    <ol style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
      {events.map((e) => (
        <li key={e.eventId}>
          <span className="mono">{fmt.time(e.createdAt)}</span> · <strong>{e.actor}</strong> moved it to {fmt.status(e.toStatus)}
          {e.quantityBefore != null && e.quantityAfter != null && e.quantityBefore !== e.quantityAfter && (
            <> (quantity {fmt.int(e.quantityBefore)} → {fmt.int(e.quantityAfter)})</>
          )}
          {e.comment && <span className="muted"> — “{e.comment}”</span>}
        </li>
      ))}
    </ol>
  );
}

const RISK_ORDER = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const;


const products = (n: number) => `${n} product${n === 1 ? "" : "s"}`;

/** "Restock from hub" for a hub truck to a store, "Hub to hub" for a truck between hubs. */
function useTruckKind(sourceId: string | null, destinationId: string) {
  const locations = useQuery({ queryKey: ["warehouses"], queryFn: ({ signal }) => api.warehouses(signal) });
  const byId = new Map((locations.data ?? []).map((w) => [w.warehouseId, w]));
  const source = sourceId ? byId.get(sourceId) : undefined;
  const destination = byId.get(destinationId);
  const kind = !destination || !source ? "Transfer" : destination.locationType === "STORE" ? (destination.hubId === source.warehouseId ? "Restock from hub" : "Restock from another hub") : "Hub to hub";
  const route = source && destination ? `${source.city} → ${destination.city}` : null;
  return { kind, route, destination };
}

const day = (value: string) => Date.parse(value.slice(0, 10));

/**
 * Where the delivery stands against the stockout, both counted from the run's "today" (its as-of date).
 * "out": the product has already run out by today, so the delivery refills an empty shelf.
 * "late": it runs out after today but before the delivery lands, by `days`.
 */
function timing(line: Recommendation): { kind: "out" | "late" | "ok"; days: number } {
  if (!line.stockoutDate || !line.expectedArrival) return { kind: "ok", days: 0 };
  if (line.asOfDate && day(line.stockoutDate) <= day(line.asOfDate)) return { kind: "out", days: 0 };
  const late = Math.round((day(line.expectedArrival) - day(line.stockoutDate)) / 86_400_000);
  return late > 0 ? { kind: "late", days: late } : { kind: "ok", days: 0 };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The short note shown next to a product: when it runs out compared with the delivery. */
function timingNote(line: Recommendation, delivery: "truck" | "delivery"): string {
  const t = timing(line);
  if (t.kind === "out") return `already out, ${delivery} refills ${fmt.date(line.expectedArrival)}`;
  if (t.kind === "late") return `runs out ${fmt.date(line.stockoutDate)}, ${plural(t.days, "day")} before the ${delivery}`;
  return `runs out ${fmt.date(line.stockoutDate)}`;
}

export function RecommendationCard({
  rec,
  lines,
  plannerLimit,
  picked,
  onPick,
}: {
  rec: Recommendation;
  picked?: boolean;
  onPick?: () => void;
  /** Every line of the shipment this recommendation belongs to, including rec itself. */
  lines?: Recommendation[];
  plannerLimit: number;
}) {
  const session = useSession();
  const toast = useToast();
  const client = useQueryClient();
  const [comment, setComment] = useState("");
  const [quantity, setQuantity] = useState(String(rec.quantity));
  const [error, setError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const all = lines && lines.length > 1 ? lines : [rec];
  const [unticked, setUnticked] = useState<Set<string>>(() => new Set());
  const open = rec.status === "PENDING_REVIEW" || rec.status === "PENDING_MANAGER";
  const manager = session.has("SUPPLY_MANAGER");
  const planner = session.has("PLANNER");
  const me = session.me?.username;
  const truck = rec.kind === "TRANSFER";
  const truckKind = useTruckKind(rec.sourceWarehouseId, rec.warehouseId);
  const multi = all.length > 1;
  const freight = all.reduce((sum, line) => sum + (line.freightCost ?? 0), 0);
  const totalValue = all.reduce((sum, line) => sum + line.totalValue, 0);
  const riskLevel = all.reduce((worst, line) => (RISK_ORDER[line.riskLevel] < RISK_ORDER[worst] ? line.riskLevel : worst), rec.riskLevel);
  const selected = all.filter((line) => !unticked.has(line.recommendationId));
  const partial = multi && selected.length < all.length;
  // A part of a shipment still needs a whole truck, so it carries the full freight.
  const decisionValue = partial ? selected.reduce((sum, line) => sum + line.quantity * line.unitCost, 0) + freight : totalValue;
  const aboveLimit = decisionValue > plannerLimit;
  const lineIds = partial ? selected.map((line) => line.recommendationId) : undefined;
  const target = selected[0] ?? rec;
  const name = truck ? `truck ${truckId(rec)}` : rec.productName;
  const outLines = all.filter((line) => timing(line).kind === "out");
  const lateLines = all.filter((line) => timing(line).kind === "late");
  const leftOver = partial ? ` ${products(all.length - selected.length)} stay waiting on a new truck.` : "";

  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["recommendations"] });
    void client.invalidateQueries({ queryKey: ["recommendation", rec.recommendationId] });
    void client.invalidateQueries({ queryKey: ["summary"] });
    void client.invalidateQueries({ queryKey: ["orders"] });
    void client.invalidateQueries({ queryKey: ["warehouses"] });
  };
  const onError = (e: unknown) => {
    setError(e instanceof ApiError ? e.friendly : "The decision could not be saved.");
    if (e instanceof ApiError && (e.status === 409 || e.status === 412)) refresh();
  };
  const approve = useMutation({
    mutationFn: () =>
      api.approve(target.recommendationId, target.version, {
        comment: comment.trim() || undefined,
        quantity: !multi && manager && override !== rec.quantity ? override : undefined,
        lineIds,
      }),
    onSuccess: ({ data }) => {
      setError(null);
      toast.show(
        data.recommendation.status === "PENDING_MANAGER"
          ? `Endorsed ${partial ? `${products(selected.length)} of ${name}` : name}. It now waits for a supply manager.${leftOver}`
          : `Approved. Draft order ${data.draftOrderId} created${multi ? ` with ${products(selected.length)}` : ""}.${leftOver}`,
      );
      refresh();
    },
    onError,
  });
  const reject = useMutation({
    mutationFn: () => api.reject(target.recommendationId, target.version, comment.trim(), lineIds),
    onSuccess: () => {
      setError(null);
      toast.show(
        truck
          ? `Rejected ${partial ? `${products(selected.length)} of ` : ""}${name} from ${rec.sourceWarehouseId} to ${rec.warehouseId}.${leftOver}`
          : `Rejected reorder for ${rec.productName}.`,
      );
      refresh();
    },
    onError,
  });
  const busy = approve.isPending || reject.isPending;
  const override = Math.round(Number(quantity));
  const overrideValid = Number.isFinite(override) && override > 0;
  const changed = !multi && manager && overrideValid && override !== rec.quantity;

  const blocker = decisionBlocker(rec, { planner, manager, username: me });

  const canTick = multi && open && !blocker;
  const toggle = (id: string) =>
    setUnticked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const part = partial ? ` ${selected.length} of ${all.length}` : "";
  const approveLabel = !manager && aboveLimit ? `Endorse${part} for manager` : changed ? `Approve ${fmt.int(override)}` : `Approve${part}`;
  const units = all.reduce((sum, line) => sum + line.quantity, 0);
  const ids = `${rec.sourceWarehouseId} → ${rec.warehouseId}`;
  const title = truck ? `Truck ${truckId(rec)} · ${ids}` : `Reorder ${fmt.int(rec.quantity)} for ${rec.warehouseId}`;
  const where = truck ? truckKind.route : truckKind.destination ? `${truckKind.destination.city} hub, from supplier ${rec.supplierId ?? ""}`.trim() : null;

  return (
    <article className={`rec ${riskLevel.toLowerCase()}`} aria-label={truck ? `${title}, ${products(all.length)}` : `${title}, ${rec.productName}`}>
      <div className="rec-top">
        {onPick && (
          <input
            type="checkbox"
            className="rec-pick"
            aria-label={`Select ${title}`}
            checked={Boolean(picked)}
            onChange={onPick}
          />
        )}
        <div style={{ minWidth: 0, flex: "1 1 0" }}>
          <div className="eyebrow">
            {truck ? (
              <>{truckKind.kind} · {products(all.length)} · {fmt.int(units)} units</>
            ) : (
              <>Reorder · <span className="mono">{rec.sku}</span></>
            )}
          </div>
          <h3>{title}</h3>
          {where && <div className="muted">{where}</div>}
          {!truck && <div className="muted">{rec.productName}</div>}
        </div>
        <div style={{ display: "grid", justifyItems: "end", gap: 4 }}>
          <span className="kpi-value rec-value">{fmt.money(totalValue)}</span>
          {partial && <span className="muted" style={{ fontSize: 13 }}>Ticked: {fmt.money(decisionValue)}</span>}
          <span className="btn-row" style={{ gap: 4 }}>
            <RiskChip level={riskLevel} />
            {open && outLines.length > 0 && (
              <span className="chip high" title="Projected to be out of stock by today; the delivery refills it">
                {multi ? `${outLines.length} already out` : "Already out"}
              </span>
            )}
            {open && lateLines.length > 0 && (
              <span className="chip high" title="Runs out after today but before the delivery lands">
                {multi ? `${lateLines.length} arrive after stockout` : "Arrives after stockout"}
              </span>
            )}
            {rec.status === "PENDING_REVIEW" && aboveLimit && <span className="chip neutral">Over {fmt.money(plannerLimit)}</span>}
            {rec.status === "PENDING_MANAGER" && <span className="chip medium">Waiting for manager</span>}
            {!open && <span className={`chip ${rec.status === "APPROVED" ? "low" : "neutral"}`}>{fmt.status(rec.status)}</span>}
          </span>
        </div>
      </div>
      {truck ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {canTick && (
                  <th style={{ width: 36 }}>
                    <input
                      type="checkbox"
                      aria-label="Tick every product"
                      checked={selected.length === all.length}
                      ref={(box) => {
                        if (box) box.indeterminate = selected.length > 0 && selected.length < all.length;
                      }}
                      onChange={() => setUnticked(selected.length === all.length ? new Set(all.map((line) => line.recommendationId)) : new Set())}
                    />
                  </th>
                )}
                <th>Product</th>
                <th className="num">Units</th>
                <th className="num">Per unit</th>
                <th className="num">Value</th>
              </tr>
            </thead>
            <tbody>
              {all.map((line) => {
                const ticked = !unticked.has(line.recommendationId);
                return (
                  <tr key={line.recommendationId} style={canTick && !ticked ? { opacity: 0.5 } : undefined}>
                    {canTick && (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Include ${line.productName}`}
                          checked={ticked}
                          onChange={() => toggle(line.recommendationId)}
                        />
                      </td>
                    )}
                    <td>
                      <div className="cell-title">{line.productName}</div>
                      <div className="cell-sub">
                        <span className="mono">{line.sku}</span>
                        {line.stockoutDate && (
                          <span style={timing(line).kind !== "ok" ? { color: "var(--high)" } : undefined}>
                            {" "}· {timingNote(line, "truck")}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="num">{fmt.int(line.quantity)}</td>
                    <td className="num">{fmt.cents(line.unitCost)}</td>
                    <td className="num">{fmt.money(line.quantity * line.unitCost)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p>{rec.reason}</p>
      )}
      {partial && (
        <p className="muted" style={{ fontSize: 13, margin: 0 }}>
          {selected.length === 0
            ? "Tick at least one product to decide."
            : `Unticked products stay waiting on a new truck. Each truck pays its own freight of ${fmt.money(freight)}.`}
        </p>
      )}
      <div className="rec-meta">
        {rec.kind === "TRANSFER" ? (
          <>
            <span>{fmt.int(rec.distanceMiles)} miles</span>
            <span>{rec.leadDays} days by truck</span>
            <span>Freight {fmt.money(freight)} for the truck</span>
          </>
        ) : (
          <>
            <span>Supplier <span className="mono">{rec.supplierId}</span></span>
            <span>{rec.leadDays} day lead time</span>
          </>
        )}
        <span>Arrives {fmt.date(rec.expectedArrival)}</span>
        {!truck && rec.stockoutDate && (
          <span style={timing(rec).kind !== "ok" ? { color: "var(--high)" } : undefined}>
            {timingNote(rec, "delivery").replace(/^./, (c) => c.toUpperCase())}
          </span>
        )}
        {!truck && <span>{fmt.cents(rec.unitCost)} per unit</span>}
        {rec.decidedBy && <span>Decided by {rec.decidedBy}</span>}
        <button type="button" className="btn small" aria-expanded={showHistory} onClick={() => setShowHistory((v) => !v)}>
          {showHistory ? "Hide history" : "History"}
        </button>
      </div>
      {showHistory && <History id={rec.recommendationId} />}
      {open && (
        <div className="rec-actions">
          {blocker ? (
            <p className="muted">{blocker}</p>
          ) : rejecting ? (
            <div className="reject-box">
              <label className="field">
                <span>Why reject? Required, saved to the audit log</span>
                <input
                  id={`comment-${rec.recommendationId}`}
                  className="input"
                  type="text"
                  name="reject-comment"
                  autoComplete="off"
                  maxLength={500}
                  autoFocus
                  placeholder="For example: donor stock is reserved for a promotion…"
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && comment.trim() && !busy) reject.mutate();
                    if (event.key === "Escape") setRejecting(false);
                  }}
                />
              </label>
              <div className="btn-row">
                <button
                  type="button"
                  className="btn danger-solid"
                  disabled={busy || selected.length === 0 || comment.trim().length === 0}
                  onClick={() => reject.mutate()}
                >
                  {reject.isPending ? "Saving…" : `Confirm reject${part}`}
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => setRejecting(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="row">
              {manager && !multi && (
                <label className="field" style={{ width: 150 }}>
                  <span>Quantity</span>
                  <input
                    id={`quantity-${rec.recommendationId}`}
                    className="input num"
                    type="number"
                    min={1}
                    step={1}
                    value={quantity}
                    aria-describedby={`quantity-note-${rec.recommendationId}`}
                    onChange={(event) => setQuantity(event.target.value)}
                  />
                </label>
              )}
              <div className="btn-row">
                <button type="button" className="btn primary" disabled={busy || selected.length === 0 || (manager && !multi && !overrideValid)} onClick={() => approve.mutate()}>
                  {approve.isPending ? "Saving…" : approveLabel}
                </button>
                <button type="button" className="btn danger" disabled={busy || selected.length === 0} onClick={() => setRejecting(true)}>
                  {`Reject${part}`}
                </button>
              </div>
            </div>
          )}
          {manager && !blocker && !multi && (
            <p id={`quantity-note-${rec.recommendationId}`} className="muted" style={{ fontSize: 13 }}>
              {changed
                ? `Override: ${fmt.int(rec.quantity)} → ${fmt.int(override)} units, new value ${fmt.money(override * rec.unitCost)}. The change is recorded in the audit log.`
                : "As a supply manager you can change the quantity before approving."}
            </p>
          )}
          {error && (
            <div className="notice error" role="alert">
              {error}
            </div>
          )}
        </div>
      )}
    </article>
  );
}
