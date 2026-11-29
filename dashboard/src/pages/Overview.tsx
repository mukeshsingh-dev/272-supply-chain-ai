import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ApiError } from "../api/client";
import { api } from "../api/endpoints";
import { fmt } from "../api/format";
import { useSession } from "../auth/session";
import { PageHead } from "../components/PageHead";
import { RiskChip } from "../components/RiskChip";
import { ErrorState, Loading } from "../components/States";
import { useToast } from "../components/toastContext";

interface Step {
  label: string;
  value: string;
  note: string;
  status: string;
  tone: "ok" | "warn" | "bad" | "neutral";
  /** A page in this app, or an absolute path outside it (Grafana) when it starts with /grafana. */
  to: string;
}

function StepBody({ step, index }: { step: Step; index: number }) {
  return (
    <>
      <span className="kpi-label">
        {index + 1} · {step.label}
      </span>
      <span className={`flow-value ${step.tone}`}>{step.value}</span>
      <span className="flow-note">{step.note}</span>
      <span className={`flow-status ${step.tone}`}>{step.status}</span>
    </>
  );
}

/** The whole pipeline on one line: feeds → quality → forecast → risk → approvals → orders. */
function FlowStrip({ steps }: { steps: Step[] }) {
  return (
    <nav className="panel flow" aria-label="Pipeline">
      <ol>
        {steps.map((step, index) => (
          <li key={step.label} data-tone={step.tone}>
            {step.to.startsWith("/grafana") ? (
              <a href={step.to} className="flow-step" target="_blank" rel="noreferrer">
                <StepBody step={step} index={index} />
              </a>
            ) : (
              <Link to={step.to} className="flow-step">
                <StepBody step={step} index={index} />
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function Overview() {
  const session = useSession();
  const toast = useToast();
  const client = useQueryClient();
  const summary = useQuery({ queryKey: ["summary"], queryFn: ({ signal }) => api.summary(signal) });
  const urgent = useQuery({
    queryKey: ["risks", "urgent"],
    queryFn: ({ signal }) => api.risks({ level: "HIGH", page: 0, size: 6 }, signal),
  });
  const optimize = useMutation({
    mutationFn: api.runOptimization,
    onSuccess: ({ data }) => {
      toast.show(`Optimization finished: ${fmt.int(data.high)} high-risk cells, ${fmt.int(data.reorders)} reorders, ${fmt.int(data.transfers)} transfers.`);
      void client.invalidateQueries();
    },
    onError: (error) => toast.show(error instanceof ApiError ? error.friendly : "Optimization failed.", "error"),
  });

  if (summary.isLoading) return <Loading />;
  if (summary.error || !summary.data) return <ErrorState error={summary.error} retry={() => void summary.refetch()} />;
  const s = summary.data;
  const pending = s.approvals.pendingReview + s.approvals.pendingManager;
  const quarantineShare = s.data.rowsLoaded + s.data.rowsQuarantined > 0 ? s.data.rowsQuarantined / (s.data.rowsLoaded + s.data.rowsQuarantined) : 0;
  const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
  const orders = s.orders.purchaseOrders + s.orders.transferOrders;
  const steps: Step[] = [
    {
      label: "Feeds",
      value: compact.format(s.data.rowsLoaded),
      note: "rows loaded from ERP feeds",
      status: s.data.latestFeed ? `Latest ${fmt.date(s.data.latestFeed)}` : "No feed yet",
      tone: s.data.rowsLoaded > 0 ? "ok" : "bad",
      to: "/grafana/",
    },
    {
      label: "Quality",
      value: compact.format(s.data.rowsQuarantined),
      note: `rows quarantined (${fmt.pct(quarantineShare, 1)})`,
      status: quarantineShare < 0.02 ? "Within limit" : "Check the feed",
      tone: quarantineShare < 0.02 ? "ok" : "warn",
      to: "/grafana/",
    },
    {
      label: "Forecast",
      value: s.model ? fmt.pct(s.model.weeklyWape) : "—",
      note: s.model ? `weekly error vs ${fmt.pct(s.model.baselineWeeklyWape)} baseline` : "no model has passed the gate",
      status: s.forecastServiceCircuit === "CLOSED" ? (s.model ? "Passed gate" : "No model") : "Service unavailable",
      tone: s.forecastServiceCircuit !== "CLOSED" || !s.model ? "bad" : "ok",
      to: "/risks",
    },
    {
      label: "Risk",
      value: fmt.int(s.optimization?.high),
      note: `high risk · ${fmt.int(s.optimization?.medium)} medium`,
      status: s.optimization ? `As of ${fmt.date(s.optimization.asOfDate)}` : "Run optimization",
      tone: (s.optimization?.high ?? 0) > 0 ? "bad" : "ok",
      to: "/risks?level=HIGH",
    },
    {
      label: "Approvals",
      value: fmt.int(pending),
      note: `waiting · ${fmt.money(s.approvals.pendingValue)}`,
      status: s.approvals.pendingManager > 0 ? `${fmt.int(s.approvals.pendingManager)} need a manager` : "Nothing for managers",
      tone: pending > 0 ? "warn" : "ok",
      to: "/approvals",
    },
    {
      label: "Orders",
      value: fmt.int(orders),
      note: `draft orders · ${fmt.money(s.orders.value)}`,
      status: `${fmt.int(s.orders.purchaseOrders)} purchase · ${fmt.int(s.orders.transferOrders)} transfer`,
      tone: "neutral",
      to: "/orders",
    },
  ];

  return (
    <>
      <PageHead
        eyebrow={s.optimization ? `Position as of ${fmt.date(s.optimization.asOfDate)}` : "No optimization run yet"}
        title="Overview"
        actions={
          session.has("PLANNER", "ADMIN") && (
            <button type="button" className="btn primary" disabled={optimize.isPending} onClick={() => optimize.mutate()}>
              {optimize.isPending ? "Running…" : "Run optimization"}
            </button>
          )
        }
      >
        Where stock will run out, what to reorder or move, and what is waiting for a decision.
      </PageHead>

      <FlowStrip steps={steps} />

      <section className="panel">
        <div className="panel-head">
          <h2>Running out first</h2>
          <Link to="/risks?level=HIGH">All high-risk items</Link>
        </div>
        {urgent.isLoading && <Loading />}
        {urgent.error && <ErrorState error={urgent.error} retry={() => void urgent.refetch()} />}
        {urgent.data && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Warehouse</th>
                  <th>Risk</th>
                  <th className="num">On hand</th>
                  <th>Stockout</th>
                  <th className="num">Lead time</th>
                </tr>
              </thead>
              <tbody>
                {urgent.data.items.map((r) => (
                  <tr key={`${r.sku}-${r.warehouseId}`}>
                    <td>
                      <Link to={`/risks?sku=${r.sku}&warehouseId=${r.warehouseId}`} className="cell-title">{r.productName}</Link>
                      <div className="cell-sub mono">{r.sku}</div>
                    </td>
                    <td className="mono">{r.warehouseId}</td>
                    <td><RiskChip level={r.riskLevel} /></td>
                    <td className="num">{fmt.int(r.onHand)}</td>
                    <td>{fmt.date(r.projectedStockoutDate)}</td>
                    <td className="num">{r.leadTimeDays.toFixed(0)} d</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
