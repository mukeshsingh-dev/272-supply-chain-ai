import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Recommendation } from "../api/types";
import { setupMockApi } from "../test/msw";
import { renderAs } from "../test/render";
import { RecommendationCard } from "./RecommendationCard";

setupMockApi();

const SHIPMENT = "3f9a21c4-0000-4000-8000-000000000001";

function line(id: string, productName: string, quantity: number): Recommendation {
  return {
    recommendationId: id,
    kind: "TRANSFER",
    sku: `SKU-${id.slice(-4)}`,
    productName,
    warehouseId: "HUB-S",
    sourceWarehouseId: "HUB-E",
    supplierId: null,
    quantity,
    unitCost: 10,
    totalValue: quantity * 10 + 50,
    freightCost: 50,
    distanceMiles: 1092,
    leadDays: 4,
    expectedArrival: "2026-01-04",
    riskLevel: "HIGH",
    reason: "Move spare stock from another hub to cover high risk",
    status: "PENDING_REVIEW",
    endorsedBy: null,
    decidedBy: null,
    version: 1,
    shipmentId: SHIPMENT,
  };
}

describe("truck card", () => {
  const lines = [line("00000000-0000-4000-8000-00000000aaaa", "Greek Yogurt", 30), line("00000000-0000-4000-8000-00000000bbbb", "Paper Towels", 20)];

  it("names the truck and lists its products", async () => {
    renderAs("pat.planner", <RecommendationCard rec={lines[0]} lines={lines} plannerLimit={10000} />, "/approvals");
    expect(await screen.findByRole("heading", { name: "Truck TRK-3F9A21 · HUB-E → HUB-S" })).toBeInTheDocument();
    expect(screen.getByText("Greek Yogurt")).toBeInTheDocument();
    expect(screen.getByText("Paper Towels")).toBeInTheDocument();
  });

  it("decides only the ticked products", async () => {
    const user = userEvent.setup();
    renderAs("pat.planner", <RecommendationCard rec={lines[0]} lines={lines} plannerLimit={10000} />, "/approvals");
    expect(await screen.findByRole("button", { name: "Approve" })).toBeEnabled();

    await user.click(screen.getByLabelText("Include Paper Towels"));
    expect(screen.getByRole("button", { name: "Approve 1 of 2" })).toBeEnabled();
    expect(screen.getByText(/Unticked products stay waiting on a new truck/)).toBeInTheDocument();

    await user.click(screen.getByLabelText("Include Greek Yogurt"));
    expect(screen.getByRole("button", { name: "Approve 0 of 2" })).toBeDisabled();
    expect(screen.getByText("Tick at least one product to decide.")).toBeInTheDocument();
  });

  it("warns when a delivery lands after the product runs out", async () => {
    const late = { ...lines[0], stockoutDate: "2026-01-01", expectedArrival: "2026-01-04" };
    renderAs("pat.planner", <RecommendationCard rec={late} plannerLimit={10000} />, "/approvals");
    expect(await screen.findByText("Arrives after stockout")).toBeInTheDocument();
    expect(screen.getByText(/3 days before the truck/)).toBeInTheDocument();
  });

  it("says a product is already out when it runs out before the run's today", async () => {
    const out = { ...lines[0], asOfDate: "2026-01-03", stockoutDate: "2026-01-01", expectedArrival: "2026-01-06" };
    renderAs("pat.planner", <RecommendationCard rec={out} plannerLimit={10000} />, "/approvals");
    expect(await screen.findByText("Already out")).toBeInTheDocument();
    expect(screen.getByText(/already out, truck refills Jan 6, 2026/)).toBeInTheDocument();
    expect(screen.queryByText("Arrives after stockout")).not.toBeInTheDocument();
  });

  it("counts lateness from the same today when the product runs out later", async () => {
    const late = { ...lines[0], asOfDate: "2026-01-03", stockoutDate: "2026-01-04", expectedArrival: "2026-01-06" };
    renderAs("pat.planner", <RecommendationCard rec={late} plannerLimit={10000} />, "/approvals");
    expect(await screen.findByText("Arrives after stockout")).toBeInTheDocument();
    expect(screen.getByText(/runs out Jan 4, 2026, 2 days before the truck/)).toBeInTheDocument();
  });

  it("shows a single transfer as a truck too, without checkboxes", async () => {
    renderAs("pat.planner", <RecommendationCard rec={lines[0]} plannerLimit={10000} />, "/approvals");
    expect(await screen.findByRole("heading", { name: /^Truck TRK-/ })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});
