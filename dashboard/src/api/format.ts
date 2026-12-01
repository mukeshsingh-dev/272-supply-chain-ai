// Display formatting shared by all pages: money, counts, dates, status labels, and short summaries
// of job and audit JSON payloads. Missing values render as an em dash.
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const moneyCents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
const integer = new Intl.NumberFormat("en-US");
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const timeFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** Null-safe formatters. date() parses YYYY-MM-DD as UTC so a day never shifts by the viewer's timezone. */
export const fmt = {
  money: (value: number | null | undefined) => (value == null ? "—" : money.format(value)),
  cents: (value: number | null | undefined) => (value == null ? "—" : moneyCents.format(value)),
  int: (value: number | null | undefined) => (value == null ? "—" : integer.format(Math.round(value))),
  pct: (value: number | null | undefined, digits = 1) => (value == null ? "—" : `${(value * 100).toFixed(digits)}%`),
  date: (value: string | null | undefined) => (value ? dateFormat.format(new Date(`${value.slice(0, 10)}T00:00:00Z`)) : "—"),
  time: (value: string | null | undefined) => (value ? timeFormat.format(new Date(value)) : "—"),
  status: (value: string) => value.replaceAll("_", " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase()),
};

/** Turns a setting key like "planner_limit_usd" into "Planner limit ($)". */
export function settingLabel(key: string): string {
  return fmt.status(key).replace(/ usd$/, " ($)");
}

function parseObject(value: string | null | undefined): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const JOB_ORDER = ["high", "medium", "overstocked", "transfers", "reorders", "superseded", "cells"];

/** Summarises a job's JSON detail as "3 high · 5 medium · ...", known counters first. */
export function jobSummary(detail: string | null | undefined): string {
  const parsed = parseObject(detail);
  if (!parsed) return detail || "—";
  const keys = [...JOB_ORDER.filter((key) => key in parsed), ...Object.keys(parsed).filter((key) => !JOB_ORDER.includes(key))];
  const parts = keys
    .filter((key) => typeof parsed[key] === "number")
    .map((key) => `${integer.format(parsed[key] as number)} ${key.replace(/([A-Z])/g, " $1").toLowerCase()}`);
  return parts.length ? parts.join(" · ") : "—";
}

/** One-line summary of an audit entry's "after" snapshot (quantity, value, or new setting), or null. */
export function auditSummary(after: string | null | undefined): string | null {
  const parsed = parseObject(after);
  if (!parsed) return null;
  const parts: string[] = [];
  if (typeof parsed.quantity === "number") parts.push(`${integer.format(parsed.quantity)} units`);
  if (typeof parsed.totalValue === "number") parts.push(money.format(parsed.totalValue));
  if (typeof parsed.value === "number") parts.push(`set to ${parsed.value}`);
  return parts.length ? parts.join(" · ") : null;
}
