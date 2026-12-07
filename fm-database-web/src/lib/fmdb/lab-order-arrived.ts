/**
 * A lab order whose results are already on file reads as "results in", even
 * if nobody moved it there.
 *
 * cl-911, 7 Dec 2026: his Thyrocare reports came in on 5 Dec and were read
 * into his record, but the order was never advanced past `paid`, so two days
 * later his app still said "we're arranging your home collection". Reports
 * reach a client by several routes (coach upload, WhatsApp, the assessment
 * upload), and none of them knows which order it answers. So the app decides
 * at read time: lab results dated on or after the day the order was paid (or
 * requested) mean the test happened. Display only; the stored order is
 * untouched. Pure, so it is unit-tested directly.
 */
import type { LabOrder } from "./lab-orders";

const OPEN = new Set(["requested", "paid", "booked", "sample_collected"]);

const day = (v: unknown): string => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : "");

export function withArrivedResults<T extends Pick<LabOrder, "status"> & Partial<LabOrder>>(
  order: T,
  labMarkersDate: unknown,
): T {
  const results = day(labMarkersDate);
  if (!results || !OPEN.has(order.status)) return order;
  const since = day(order.paid_at) || day(order.recommended_at) || day(order.created_at);
  if (!since || results < since) return order;
  return { ...order, status: "results_in", results_snapshot_date: order.results_snapshot_date || results };
}
