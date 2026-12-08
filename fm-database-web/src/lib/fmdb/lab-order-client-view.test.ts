import { describe, expect, it } from "vitest";
import { clientLabOrderView, type LabOrder } from "./lab-orders";

// cl-911, 8 Dec 2026: the phone payload carried our cost, who recommended the
// order, Razorpay ids and the lab booking stamp.
describe("clientLabOrderView", () => {
  it("drops every internal field and keeps what the pay screen reads", () => {
    const o = {
      order_id: "lo-1", client_id: "cl-911", created_at: "2026-12-01", provider: "thyrocare", profile_id: 7,
      addon_slugs: ["hba1c"], lines: [], includes: ["Kidney"], amount_inr: 1999, our_cost_inr: 900, status: "recommended",
      recommended_by: "shivani", recommended_at: "2026-12-01", coach_note: "for your kidneys", logistics: null,
      razorpay_order_id: "order_X", razorpay_payment_id: "pay_Y", paid_at: null, booked_with_acumen_at: "2026-12-02",
      sample_collected_on: null, results_snapshot_date: null, fasting_required: true, notes: "coach only",
    } as unknown as LabOrder;
    const v = clientLabOrderView(o) as Record<string, unknown>;
    for (const k of ["our_cost_inr", "recommended_by", "razorpay_order_id", "razorpay_payment_id", "booked_with_acumen_at", "client_id", "notes", "logistics"]) {
      expect(v).not.toHaveProperty(k);
    }
    expect(v).toMatchObject({ order_id: "lo-1", amount_inr: 1999, status: "recommended", coach_note: "for your kidneys", fasting_required: true });
  });
});
