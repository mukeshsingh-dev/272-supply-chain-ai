import { CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fmt } from "../api/format";
import type { Risk } from "../api/types";
import { useTokens } from "../components/useTokens";
import type { StockPoint } from "./stockProjection";

export function StockChart({
  points,
  risk,
  arrivals,
}: {
  points: StockPoint[];
  risk: Pick<Risk, "reorderPoint" | "safetyStock">;
  arrivals: { date: string; label: string }[];
}) {
  const t = useTokens();
  const short = (value: string) => fmt.date(value).replace(/, \d{4}$/, "");
  const runsOut = points.find((p) => p.plan === 0)?.date;
  const inRange = (date: string) => points.some((p) => p.date === date.slice(0, 10));
  const hasAction = points.some((p) => p.withAction != null);
  return (
    <figure style={{ margin: 0 }}>
      <div style={{ width: "100%", height: 260 }}>
        <ResponsiveContainer>
          <ComposedChart data={points} margin={{ top: 18, right: 12, bottom: 0, left: -8 }}>
            <CartesianGrid stroke={t["--line"]} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="date" tickFormatter={short} tick={{ fill: t["--muted"], fontSize: 11 }} stroke={t["--line"]} minTickGap={28} />
            <YAxis tick={{ fill: t["--muted"], fontSize: 11 }} stroke={t["--line"]} allowDecimals={false} />
            <Tooltip
              contentStyle={{ background: t["--surface"], border: `1px solid ${t["--line"]}`, borderRadius: 6, color: t["--ink"] }}
              labelFormatter={(value) => fmt.date(String(value))}
              formatter={(value, name) => [fmt.int(Number(value)), name]}
            />
            <Legend wrapperStyle={{ fontSize: 12, color: t["--muted"] }} />
            <ReferenceLine y={risk.reorderPoint} stroke={t["--medium"]} strokeDasharray="5 4" label={{ value: "Reorder point", position: "insideTopRight", fill: t["--medium"], fontSize: 11 }} />
            <ReferenceLine y={risk.safetyStock} stroke={t["--muted"]} strokeDasharray="2 4" label={{ value: "Safety stock", position: "insideBottomRight", fill: t["--muted"], fontSize: 11 }} />
            {runsOut && <ReferenceLine x={runsOut} stroke={t["--high"]} label={{ value: "Runs out", position: "top", fill: t["--high"], fontSize: 11 }} />}
            {arrivals.filter((a) => inRange(a.date)).map((a) => (
              <ReferenceLine key={`${a.date}-${a.label}`} x={a.date.slice(0, 10)} stroke={t["--accent"]} strokeDasharray="4 3" label={{ value: a.label, position: "insideTopLeft", fill: t["--accent"], fontSize: 11 }} />
            ))}
            <Line type="stepAfter" dataKey="plan" name="Current plan" stroke={t["--ink"]} strokeWidth={2} dot={false} isAnimationActive={false} />
            {hasAction && <Line type="stepAfter" dataKey="withAction" name="If approved" stroke={t["--accent"]} strokeWidth={2.5} dot={false} isAnimationActive={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="muted" style={{ fontSize: 12 }}>
        Stock on hand plus deliveries, minus the forecast demand each day. Current plan counts open purchase orders only.
      </figcaption>
    </figure>
  );
}
