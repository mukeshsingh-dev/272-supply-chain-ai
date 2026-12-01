// Bulk decision bar for the Approvals page: select several cards, then approve or reject them all
// with one shared comment. Each card is sent as its own API call, so one failure does not stop the rest.
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import { fmt } from "../api/format";
import type { Recommendation } from "../api/types";
import { useToast } from "../components/toastContext";

interface Outcome {
  approved: number;
  endorsed: number;
  rejected: number;
  failed: string[];
}

function plural(n: number, word: string) {
  return `${fmt.int(n)} ${word}${n === 1 ? "" : "s"}`;
}

/** Toast text for a finished batch, e.g. "3 orders approved · 1 endorsed for a manager". */
function describe(outcome: Outcome): string {
  const parts: string[] = [];
  if (outcome.approved) parts.push(`${plural(outcome.approved, "order")} approved`);
  if (outcome.endorsed) parts.push(`${fmt.int(outcome.endorsed)} endorsed for a manager`);
  if (outcome.rejected) parts.push(`${fmt.int(outcome.rejected)} rejected`);
  if (outcome.failed.length) parts.push(`${fmt.int(outcome.failed.length)} failed: ${outcome.failed[0]}`);
  return parts.join(" · ") || "Nothing was decided.";
}

/**
 * Select-all checkbox, shared comment and Approve/Reject buttons for the picked cards. Hidden when the
 * user cannot decide any card on the page. A comment is required to reject.
 */
export function BulkBar({
  groups,
  eligible,
  picked,
  onPickAll,
  onDone,
  note,
}: {
  groups: Recommendation[][];
  eligible: string[];
  picked: Set<string>;
  onPickAll: (all: boolean) => void;
  onDone: () => void;
  note?: string;
}) {
  const toast = useToast();
  const client = useQueryClient();
  const [comment, setComment] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const chosen = groups.filter((lines) => picked.has(lines[0].recommendationId));
  const value = chosen.reduce((sum, lines) => sum + lines.reduce((s, line) => s + line.totalValue, 0), 0);
  const allPicked = eligible.length > 0 && eligible.every((id) => picked.has(id));
  const busy = progress !== null;

  // Decides cards one by one, in order, so progress can be shown and each call carries its own
  // If-Match version and idempotency key.
  async function run(action: "approve" | "reject") {
    const outcome: Outcome = { approved: 0, endorsed: 0, rejected: 0, failed: [] };
    setProgress({ done: 0, total: chosen.length });
    for (const [index, lines] of chosen.entries()) {
      const head = lines[0];
      try {
        if (action === "approve") {
          // No lineIds, so the server decides every line of the shipment.
          const { data } = await api.approve(head.recommendationId, head.version, { comment: comment.trim() || undefined });
          // An above-limit planner approval comes back as an endorsement waiting for a manager.
          if (data.recommendation.status === "PENDING_MANAGER") outcome.endorsed += 1;
          else outcome.approved += 1;
        } else {
          await api.reject(head.recommendationId, head.version, comment.trim());
          outcome.rejected += 1;
        }
      } catch (error) {
        outcome.failed.push(error instanceof ApiError ? error.friendly : "The decision could not be saved.");
      }
      setProgress({ done: index + 1, total: chosen.length });
    }
    setProgress(null);
    setComment("");
    onDone();
    toast.show(describe(outcome), outcome.failed.length ? "error" : undefined);
    // Refresh every cached view a decision can change (inbox, summary, orders, map).
    for (const key of ["recommendations", "summary", "orders", "warehouses"]) void client.invalidateQueries({ queryKey: [key] });
  }

  if (eligible.length === 0) return null;

  return (
    <div className="panel bulk-bar" role="region" aria-label="Decide several at once">
      <label className="bulk-all">
        <input
          type="checkbox"
          aria-label="Select every item you can decide on this page"
          checked={allPicked}
          ref={(box) => {
            if (box) box.indeterminate = picked.size > 0 && !allPicked;
          }}
          disabled={busy}
          onChange={() => onPickAll(!allPicked)}
        />
        <span>
          {picked.size ? (
            <>
              <strong>{fmt.int(picked.size)} selected</strong> · {fmt.money(value)}
            </>
          ) : (
            `Select all ${fmt.int(eligible.length)} you can decide`
          )}
        </span>
      </label>
      {picked.size > 0 && (
        <>
          <input
            id="bulk-comment"
            className="input"
            type="text"
            name="bulk-comment"
            autoComplete="off"
            aria-label="Comment for every selected item"
            maxLength={500}
            placeholder="Comment for all, required to reject…"
            value={comment}
            disabled={busy}
            onChange={(event) => setComment(event.target.value)}
          />
          <div className="btn-row">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void run("approve")}>
              {progress ? `Saving ${progress.done} of ${progress.total}…` : `Approve ${fmt.int(picked.size)}`}
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={busy || comment.trim().length === 0}
              title={comment.trim().length === 0 ? "Add a comment to reject" : undefined}
              onClick={() => void run("reject")}
            >
              Reject {fmt.int(picked.size)}
            </button>
          </div>
        </>
      )}
      {picked.size > 0 && note && <p className="muted bulk-note">{note}</p>}
    </div>
  );
}
