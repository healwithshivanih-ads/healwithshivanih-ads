import { describe, expect, it } from "vitest";
import { withArrivedResults } from "./lab-order-arrived";

const order = (status: string, paid_at: string | null = "2026-11-24T09:12:13.161Z") =>
  ({ status, paid_at, recommended_at: "2026-11-22T14:56:08.071Z", results_snapshot_date: null }) as never;

describe("an order with its results on file reads as results in (cl-911)", () => {
  it("paid, with results after payment", () => {
    const o = withArrivedResults(order("paid"), "2026-12-05");
    expect(o).toMatchObject({ status: "results_in", results_snapshot_date: "2026-12-05" });
  });
  it("booked or collected moves on too; a requested order counts from its recommendation", () => {
    expect(withArrivedResults(order("booked"), "2026-12-05")).toMatchObject({ status: "results_in" });
    expect(withArrivedResults(order("requested", null), "2026-12-05")).toMatchObject({ status: "results_in" });
  });
  it("older results do not answer a new order", () => {
    expect(withArrivedResults(order("paid"), "2026-10-01")).toMatchObject({ status: "paid" });
  });
  it("no results, or an order not open, is left alone", () => {
    expect(withArrivedResults(order("paid"), null)).toMatchObject({ status: "paid" });
    expect(withArrivedResults(order("recommended"), "2026-12-05")).toMatchObject({ status: "recommended" });
    expect(withArrivedResults(order("cancelled"), "2026-12-05")).toMatchObject({ status: "cancelled" });
  });
});
