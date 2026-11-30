import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../mocks/server";
import { setupMockApi } from "../test/msw";
import { renderAs } from "../test/render";
import { WarehouseSelect } from "./WarehouseSelect";

setupMockApi();

const location = (warehouseId: string, city: string, hubId: string | null = null) => ({
  warehouseId, name: city, city, state: "", latitude: 0, longitude: 0,
  locationType: hubId ? "STORE" : "HUB", region: hubId ? "WEST" : "WEST", hubId,
  high: 0, medium: 0, low: 0, overstocked: 0, pendingInbound: 0, pendingOutbound: 0,
});

describe("WarehouseSelect", () => {
  it("lists the hubs first, then each hub's stores under its region", async () => {
    server.use(
      http.get("*/api/v1/warehouses", () =>
        HttpResponse.json([location("ST-02", "Las Vegas", "HUB-W"), location("HUB-W", "Los Angeles"), location("ST-01", "Reno", "HUB-W")]),
      ),
    );
    renderAs("vic.viewer", <WarehouseSelect id="w" value="" onChange={() => undefined} />);
    const select = screen.getByRole("combobox");
    await within(select).findByRole("option", { name: "HUB-W · Los Angeles" });
    expect(within(select).getAllByRole("option").map((o) => o.getAttribute("value"))).toEqual(["", "HUB-W", "ST-01", "ST-02"]);
    expect(within(select).getByRole("group", { name: "West stores" })).toBeInTheDocument();
  });
});
