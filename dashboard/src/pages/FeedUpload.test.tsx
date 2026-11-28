import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { PRODUCTS, WAREHOUSES } from "../mocks/data";
import { setupMockApi } from "../test/msw";
import { renderAs } from "../test/render";
import { FeedUpload } from "./FeedUpload";

setupMockApi();

const HEADER = "feed_date,sale_id,sku,warehouse_id,units_sold,unit_price,promo_flag";

/** 60 sales rows for 2026-12-01 (the day after the mock data ends); the last three are bad. */
function demoFile() {
  const sku = PRODUCTS[0].sku;
  const wh = WAREHOUSES[0].warehouseId;
  const rows = Array.from({ length: 57 }, (_, i) => `2026-12-01,S-${i},${sku},${wh},${i % 5},3.50,0`);
  rows.push(`2026-12-01,S-X1,,${wh},1,3.50,0`, `2026-12-01,S-0,${sku},${wh},1,3.50,0`, `2026-12-02,S-X3,${sku},${wh},1,3.50,0`);
  return new File([`${HEADER}\n${rows.join("\n")}\n`], "sales-2026-12-01.csv", { type: "text/csv" });
}

describe("feed upload", () => {
  it("previews the file, then shows each quarantined row with its reason", async () => {
    const user = userEvent.setup();
    renderAs("ada.admin", <FeedUpload />, "/admin");
    expect(await screen.findByDisplayValue("2026-12-01")).toBeInTheDocument();

    await user.upload(screen.getByLabelText("CSV file"), demoFile());
    expect(await screen.findByText("Columns match a sales feed")).toBeInTheDocument();
    expect(screen.getByText(/60 rows/)).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "First rows of the file" })).getAllByRole("row")).toHaveLength(11);

    await user.click(screen.getByRole("button", { name: "Upload and check" }));
    expect(await screen.findByText("3 of 60 rows quarantined, 57 loaded")).toBeInTheDocument();
    const bad = within(screen.getByRole("table", { name: "Quarantined rows" }));
    expect(bad.getByText("Missing product")).toBeInTheDocument();
    expect(bad.getByText("Same ID appears twice in the file")).toBeInTheDocument();
    expect(bad.getByText("Date differs from the feed date")).toBeInTheDocument();
    // New sales only reach optimization with that day's inventory, so no button here.
    expect(screen.queryByRole("button", { name: "Run optimization" })).not.toBeInTheDocument();
    expect(screen.getByText(/these sales count once inventory/)).toBeInTheDocument();
  });

  it("offers to rerun optimization after new inventory is loaded", async () => {
    const user = userEvent.setup();
    renderAs("ada.admin", <FeedUpload />, "/admin");
    await screen.findByDisplayValue("2026-12-01");
    await user.selectOptions(screen.getByRole("combobox"), "inventory");
    const header = "feed_date,inventory_id,sku,warehouse_id,on_hand,on_order,reorder_point,stockout_flag";
    const rows = PRODUCTS.slice(0, 5).map((p, i) => `2026-12-01,I-${i},${p.sku},${WAREHOUSES[0].warehouseId},0,0,40,True`);
    await user.upload(screen.getByLabelText("CSV file"), new File([`${header}\n${rows.join("\n")}\n`], "inv.csv", { type: "text/csv" }));
    await screen.findByText("Columns match an inventory feed");

    await user.click(screen.getByRole("button", { name: "Upload and check" }));
    expect(await screen.findByText("All 5 rows passed the checks")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run optimization" })).toBeEnabled();
  });

  it("warns about the wrong columns before upload and explains the rejection after", async () => {
    const user = userEvent.setup();
    renderAs("ada.admin", <FeedUpload />, "/admin");
    await screen.findByDisplayValue("2026-12-01");
    await user.selectOptions(screen.getByRole("combobox"), "inventory");
    await user.upload(screen.getByLabelText("CSV file"), demoFile());
    expect(await screen.findByText("Columns do not match an inventory feed")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Upload and check" }));
    expect(await screen.findByText("File rejected: the columns do not match an inventory feed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run optimization" })).not.toBeInTheDocument();
  });
});
