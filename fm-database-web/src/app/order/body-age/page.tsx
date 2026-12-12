/**
 * /order/body-age — the public order page for the body age report.
 *
 * OFF by default: 404 unless BODY_AGE_ORDER_PAGE is "test" or (from the launch moment) "live"; see
 * body-age-orders.ts. Every word a buyer reads here is in order-copy.ts and was approved by Shivani on 21 Nov 2026.
 */
import { notFound } from "next/navigation";
import { BODY_AGE_PRICE_INR, orderPageMode } from "@/lib/fmdb/body-age-orders";
import { OrderForm } from "./order-form";

export const dynamic = "force-dynamic";

// The landing page's checklist links here with ?kind=deeper&two=1 so the choice carries over (12 Dec 2026).
export default async function BodyAgeOrderPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const mode = orderPageMode(process.env.BODY_AGE_ORDER_PAGE, Date.now());
  if (mode === "off") notFound();
  // The laboratory needs about 36 hours to arrange a home visit (India time).
  const minDate = new Date(Date.now() + (5.5 + 36) * 3600 * 1000).toISOString().slice(0, 10);
  return (
    <OrderForm
      test={mode === "test"}
      minDate={minDate}
      prices={BODY_AGE_PRICE_INR}
      initialKind={q.kind === "deeper" ? "deeper" : "standard"}
      initialTwo={q.two === "1"}
    />
  );
}
