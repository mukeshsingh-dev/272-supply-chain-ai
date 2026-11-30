import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { setupMockApi } from "../test/msw";
import { renderAs } from "../test/render";
import { Approvals } from "./Approvals";

setupMockApi();

async function cards() {
  await screen.findAllByRole("article");
  return screen.getAllByRole("article");
}

function valueOf(card: HTMLElement) {
  const text = within(card).getByText(/^\$[\d,]+$/).textContent ?? "$0";
  return Number(text.replace(/[$,]/g, ""));
}

describe("approval inbox role rules", () => {
  it("shows a viewer the inbox without any decision buttons", async () => {
    renderAs("vic.viewer", <Approvals />, "/approvals");
    const list = await cards();
    expect(screen.getByText(/Read only/)).toBeInTheDocument();
    expect(within(list[0]).queryByRole("button", { name: /approve|endorse/i })).not.toBeInTheDocument();
    expect(within(list[0]).getByText(/Only planners and supply managers can decide/)).toBeInTheDocument();
  });

  it("asks a planner to endorse orders above the limit and hides the quantity field", async () => {
    renderAs("pat.planner", <Approvals />, "/approvals");
    const list = await cards();
    const large = list.find((card) => valueOf(card) > 10000)!;
    const small = list.find((card) => valueOf(card) <= 10000)!;
    expect(within(large).getByText("Over $10,000")).toBeInTheDocument();
    expect(within(large).queryByText("Waiting for manager")).not.toBeInTheDocument();
    expect(within(large).getByRole("button", { name: "Endorse for manager" })).toBeEnabled();
    expect(within(small).getByRole("button", { name: "Approve" })).toBeEnabled();
    expect(within(small).queryByLabelText("Quantity")).not.toBeInTheDocument();
  });

  it("asks for a reason only when rejecting", async () => {
    const user = userEvent.setup();
    renderAs("pat.planner", <Approvals />, "/approvals");
    const [first] = await cards();
    expect(within(first).queryByLabelText(/Why reject/)).not.toBeInTheDocument();
    await user.click(within(first).getByRole("button", { name: "Reject" }));
    const confirm = within(first).getByRole("button", { name: "Confirm reject" });
    expect(confirm).toBeDisabled();
    await user.type(within(first).getByLabelText(/Why reject/), "donor stock reserved");
    expect(confirm).toBeEnabled();
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    expect(within(first).queryByLabelText(/Why reject/)).not.toBeInTheDocument();
  });

  it("lets a planner approve a small order and reports the draft order", async () => {
    const user = userEvent.setup();
    renderAs("pat.planner", <Approvals />, "/approvals");
    const list = await cards();
    const small = list.find((card) => valueOf(card) <= 10000)!;
    await user.click(within(small).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.getByText(/Approved\. Draft order DPO-000001 created\./)).toBeInTheDocument());
  });

  it("gives a supply manager the quantity override", async () => {
    const user = userEvent.setup();
    renderAs("max.manager", <Approvals />, "/approvals");
    const [first] = await cards();
    const quantity = within(first).getByLabelText("Quantity");
    await user.clear(quantity);
    await user.type(quantity, "12");
    expect(within(first).getByRole("button", { name: "Approve 12" })).toBeEnabled();
    expect(within(first).getByText(/Override:/)).toBeInTheDocument();
  });

  it("hides the bulk bar from a viewer", async () => {
    renderAs("vic.viewer", <Approvals />, "/approvals");
    await cards();
    expect(screen.queryByRole("region", { name: "Decide several at once" })).not.toBeInTheDocument();
  });

  it("lets a planner approve several orders at once", async () => {
    const user = userEvent.setup();
    renderAs("pat.planner", <Approvals />, "/approvals");
    const list = await cards();
    const small = list.filter((card) => !within(card).queryByRole("table") && valueOf(card) <= 10000).slice(0, 2);
    for (const card of small) await user.click(within(card).getByRole("checkbox", { name: /^Select (Truck|Reorder)/ }));
    const bar = screen.getByRole("region", { name: "Decide several at once" });
    expect(within(bar).getByText("2 selected")).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: /^Reject 2$/ })).toBeDisabled();
    await user.click(within(bar).getByRole("button", { name: "Approve 2" }));
    await waitFor(() => expect(screen.getByText(/2 orders approved/)).toBeInTheDocument());
  });

  it("selects every item the user can decide", async () => {
    const user = userEvent.setup();
    renderAs("pat.planner", <Approvals />, "/approvals");
    await cards();
    const bar = screen.getByRole("region", { name: "Decide several at once" });
    await user.click(within(bar).getByRole("checkbox"));
    const selectable = screen.getAllByRole("checkbox", { name: /^Select (Truck|Reorder)/ });
    expect(selectable.every((box) => (box as HTMLInputElement).checked)).toBe(true);
    expect(within(bar).getByText(`${selectable.length} selected`)).toBeInTheDocument();
  });
});
