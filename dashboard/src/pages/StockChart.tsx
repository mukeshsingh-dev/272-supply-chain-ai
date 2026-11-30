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
  // One marker per day: several deliveries landing the same day share a label instead of overprinting.
  const byDay = [...arrivals.filter((a) => inRange(a.date)).reduce((days, a) => {
    const day = a.date.slice(0, 10);
    const labels = days.get(day) ?? [];
    if (!labels.includes(a.label)) labels.push(a.label);
    return days.set(day, labels);
  }, new Map<string, string[]>())];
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
            {byDay.map(([date, labels], index) => (
              <ReferenceLine
                key={date}
                x={date}
                stroke={t["--accent"]}
                strokeDasharray="4 3"
                // Each day's label sits one row lower than the previous day's, so neighbors never overprint.
                label={({ viewBox }: { viewBox?: { x?: number; y?: number } }) => (
                  <text x={(viewBox?.x ?? 0) + 4} y={(viewBox?.y ?? 0) + 12 + index * 14} fill={t["--accent"]} fontSize={11}>
                    {labels.join(" + ")}
                  </text>
                )}
              />
            ))}
            <Line type="stepAfter" dataKey="plan" name="With deliveries on the way" stroke={t["--ink"]} strokeWidth={2} dot={false} isAnimationActive={false} />
            {hasAction && <Line type="stepAfter" dataKey="withAction" name="If the new truck is approved" stroke={t["--accent"]} strokeWidth={2.5} dot={false} isAnimationActive={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="muted" style={{ fontSize: 12 }}>
        Stock on the shelf each day after forecast sales. "With deliveries on the way" counts trucks already coming; "If the new truck is
        approved" adds the suggested one. Both reach 0 later only because the trucks after this one are not planned yet.
      </figcaption>
    </figure>
  );
}
