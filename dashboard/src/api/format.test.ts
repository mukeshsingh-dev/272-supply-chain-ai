import { describe, expect, it } from "vitest";
import { auditSummary, jobSummary, settingLabel } from "./format";

describe("readable admin and audit text", () => {
  it("turns an optimization job's JSON into counts", () => {
    const detail = JSON.stringify({ high: 35, cells: 3960, runId: "95a26b1b", medium: 575, reorders: 0, transfers: 25, superseded: 25, overstocked: 21 });
    expect(jobSummary(detail)).toBe("35 high · 575 medium · 21 overstocked · 25 transfers · 0 reorders · 25 superseded · 3,960 cells");
  });

  it("keeps plain job text and marks empty detail", () => {
    expect(jobSummary("/tmp/data")).toBe("/tmp/data");
    expect(jobSummary("")).toBe("—");
  });

  it("labels settings in words", () => {
    expect(settingLabel("freight_cost_per_mile")).toBe("Freight cost per mile");
    expect(settingLabel("planner_limit_usd")).toBe("Planner limit ($)");
  });

  it("summarizes the audit after-state", () => {
    expect(auditSummary(JSON.stringify({ status: "APPROVED", quantity: 216, totalValue: 14444 }))).toBe("216 units · $14,444");
    expect(auditSummary(JSON.stringify({ key: "safety_days", value: 7 }))).toBe("set to 7");
    expect(auditSummary(null)).toBeNull();
  });
});
