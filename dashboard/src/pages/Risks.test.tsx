import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";
import { setupMockApi } from "../test/msw";
import { renderAs } from "../test/render";
import { Risks } from "./Risks";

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
