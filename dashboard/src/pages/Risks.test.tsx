import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";
import { setupMockApi } from "../test/msw";
import { renderAs } from "../test/render";
import { CoverBar, Risks } from "./Risks";
import { shelfDays } from "./stockProjection";

setupMockApi();

// The drawer's charts measure their box and read the colour scheme; jsdom has neither.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});

describe("stock left bar", () => {
  it("counts only shelf stock, not stock still on order", () => {
    render(<CoverBar risk={{ onHand: 0, meanDailyDemand: 8.8, leadTimeDays: 2 }} />);
    expect(screen.getByRole("img", { name: "0 d left · 2 d lead" })).toBeInTheDocument();
  });

  it("turns red when the shelf empties before the lead time", () => {
    const { container } = render(<CoverBar risk={{ onHand: 14, meanDailyDemand: 26.9, leadTimeDays: 2 }} />);
    expect(container.querySelector(".cover-fill.high")).not.toBeNull();
  });

  it("shows the horizon when there is no demand or plenty of stock", () => {
    expect(shelfDays({ onHand: 5, meanDailyDemand: 0 })).toBeNull();
    render(<CoverBar risk={{ onHand: 900, meanDailyDemand: 3, leadTimeDays: 2 }} />);
    expect(screen.getByRole("img", { name: "28+ d left · 2 d lead" })).toBeInTheDocument();
  });
});

describe("risk list", () => {
  it("opens a row without changing the Location filter", async () => {
    const user = userEvent.setup();
    renderAs("pat.planner", <Risks />, "/risks");
    const location = (await screen.findByLabelText("Location")) as HTMLSelectElement;
    expect(location.value).toBe("");

    const rows = await screen.findAllByRole("row", { name: /^Open .* at / });
    await user.click(rows[0]);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(location.value).toBe("");
  });
});
