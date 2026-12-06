/**
 * WhatsApp alert for a lab order that needs booking. Moved out of the Razorpay
 * webhook (Dec 2026) so a POSTPAID request (/api/lab-order/[id]/pay, no payment)
 * alerts the same people with the same templates.
 */
import fs from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { getPlansRoot } from "@/lib/fmdb/paths";
import { isPostpaidOrder, type LabOrder } from "@/lib/fmdb/lab-orders";
import { loadLabProvider, orderProviderSlug } from "@/lib/fmdb/lab-providers";
import { orderPretest } from "@/lib/fmdb/lab-pretest";

/** Profile id → the label for its hormone/extra test block (v3 message). */
const HORMONE_HEADER: Record<number, string> = {
  2: "Reproductive hormones",
  3: "Perimenopause hormones",
  4: "Male hormones",
};


/**
 * Age + sex label for the lab-partner alert (e.g. "42F"), read from
 * clients/<id>/client.yaml. Age from date_of_birth, else the age_band
 * midpoint. Best-effort: returns "" on any miss so a booking still notifies
 * without it. Acumen wants age for reference ranges / tube selection.
 */
async function clientAgeSexLabel(clientId: string): Promise<string> {
  try {
    const raw = await fs.readFile(path.join(getPlansRoot(), "clients", clientId, "client.yaml"), "utf8");
    const c = (yaml.load(raw) ?? {}) as Record<string, unknown>;
    const sex = typeof c.sex === "string" ? c.sex.trim().toUpperCase().slice(0, 1) : "";
    let age = "";
    const dob = typeof c.date_of_birth === "string" ? c.date_of_birth.trim() : "";
    if (dob) {
      const y = Math.floor((Date.now() - new Date(`${dob}T00:00:00Z`).getTime()) / (365.25 * 86_400_000));
      if (y > 0 && y < 130) age = String(y);
    }
    if (!age && typeof c.age_band === "string" && c.age_band.trim()) {
      const m = c.age_band.match(/(\d+)\s*-\s*(\d+)/);
      age = m ? String(Math.round((Number(m[1]) + Number(m[2])) / 2)) : c.age_band.trim();
    }
    return [age, sex].filter(Boolean).join(""); // "42F" | "42" | "F" | ""
  } catch {
    return "";
  }
}

/**
 * Best-effort: WhatsApp the people who must act the moment a booking is paid.
 * WHO depends on the order's lab (its catalogue `alert_recipients_env`):
 *   - Acumen (backup, `partner_whatsapp`): LAB_PARTNER_WHATSAPP — the lab
 *     partner (Abhinav) + the coach's own + admin numbers.
 *   - Thyrocare (primary, `manual`): THYROCARE_ALERT_WHATSAPP — the coach, who
 *     books Thyrocare herself; falls back to COACH_NOTIFY_PHONE. NEVER the
 *     Acumen list, so Acumen's partner is not pinged for a Thyrocare order.
 * Self-contained (no "use server" import) so it runs from this route; sends the
 * Meta-approved `fm_lab_booking_v*` templates via the self-hosted WhatsApp
 * server. INERT until WHATSAPP_SERVER_URL + WHATSAPP_SERVER_API_KEY and the
 * recipient env are set on Fly. Never throws into the webhook — the payment is
 * already recorded; a notify failure is logged, not surfaced.
 *
 * Meta rejects template params containing newlines / tabs / 4+ spaces, so every
 * param is flattened to single-spaced text.
 */
export async function notifyLabPartner(order: LabOrder): Promise<void> {
  const url = (process.env.WHATSAPP_SERVER_URL ?? "").replace(/\/$/, "");
  const apiKey = process.env.WHATSAPP_SERVER_API_KEY ?? "";
  // The order's own lab decides who is alerted (see the doc comment above).
  const provider = await loadLabProvider(orderProviderSlug(order));
  const envName = provider?.alertRecipientsEnv || "";
  let rawRecipients = envName ? (process.env[envName] ?? "") : "";
  if (!rawRecipients.trim() && provider?.booking === "manual") {
    rawRecipients = process.env.COACH_NOTIFY_PHONE ?? "";
  }
  if (!rawRecipients.trim()) {
    console.error(`[lab-notify] no WhatsApp recipients for ${order.provider} order ${order.order_id} — set ${envName || "an alert env"} on Fly`);
  }
  // Comma-separated list → clean each to "+digits", drop junk, de-dup.
  const recipients = [
    ...new Set(
      rawRecipients
        .split(",")
        .map((s) => s.replace(/[^\d+]/g, ""))
        .filter((s) => s.replace(/\D/g, "").length >= 8),
    ),
  ];
  if (!url || !apiKey || recipients.length === 0) return; // not configured → no-op

  const l = order.logistics;
  if (!l) return; // no collection details → nothing actionable to send
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const panel = order.lines[0]?.label ?? "Lab panel";
  const fasting = order.fasting_required ? " · fasting sample" : "";
  const slot = l.preferred_slot.replace(/_/g, " ");
  // An add-on with its own draw timing (aldosterone/renin: 9-10 am, seated
  // first) must reach the coach at booking time, or ThyroNXT's 7 am default
  // is booked. Rides on the collection field: no new template placeholder.
  const { drawNotes } = orderPretest(null, provider?.addons ?? [], order.addon_slugs ?? []);
  const drawTag = drawNotes.length ? ` · ${drawNotes.join(" · ")}` : "";
  // Include the client's age/sex on the "Client:" line (e.g. "Meghana Dighe · 42F")
  // so the lab has it for reference ranges. Folded into {{1}} to avoid a new
  // template placeholder (which would need Meta re-approval).
  const ageSex = await clientAgeSexLabel(order.client_id);
  const nameField = ageSex ? `${flat(l.full_name)} · ${ageSex}` : flat(l.full_name);
  // The gender/age profiles (ids 2–4) are "Base panel + <profile>" — the Base
  // panel is always included — so label the package that way for Acumen (e.g.
  // "Base + Perimenopause"). Base itself (id 1) and add-on-only orders stay as-is.
  // An add-on-only order (client's recent report already covers the Base panel)
  // has no package — its first line is just the first test, which read as if the
  // whole booking were one test.
  const baseName = provider?.profiles.find((p) => p.id === 1)?.name || "Base Panel";
  const labTag = provider && provider.booking === "manual" ? ` · book with ${provider.displayName}` : "";
  // Postpaid: the client pays the lab at collection, so the booking must be made
  // as Postpaid and the lab collects the list price shown here.
  const payTag = isPostpaidOrder(order)
    ? ` · POSTPAID: client pays ${provider?.displayName ?? "the lab"} ₹${order.amount_inr.toLocaleString("en-IN")} at collection`
    : "";
  const packageName =
    (order.profile_id === 1 ? baseName
    : order.profile_id != null ? `Base + ${panel}`
    : `Individual tests (${order.includes?.length || order.lines.length})`) + labTag + payTag;
  const listText = order.includes?.length ? order.includes.join("; ") : panel;
  // Our cost = what the lab invoices us (order.our_cost_inr — profile cost + any
  // add-on costs). NOT the client MRP; the lab never sees margin.
  const ourCost = `₹${(order.our_cost_inr ?? 0).toLocaleString("en-IN")}`;

  // v3 (fm_lab_booking_v3): the readable layout — bold labels + the tests split
  // into a Base-panel block and a hormones/add-ons block (bullet " · " within
  // each; true per-test line breaks aren't allowed inside a param). Split by
  // matching against the Base profile's includes from the catalogue.
  const baseIncludes = new Set(provider?.profiles.find((p) => p.id === 1)?.includes ?? []);
  const allTests = order.includes?.length ? order.includes : [panel];
  const baseTests = baseIncludes.size ? allTests.filter((t) => baseIncludes.has(t)) : allTests;
  const extraTests = baseIncludes.size ? allTests.filter((t) => !baseIncludes.has(t)) : [];
  const groupHeader =
    order.profile_id == null ? "Tests"
    : HORMONE_HEADER[order.profile_id] || "Hormones & add-ons";
  const collectionLine = `${l.preferred_date}, ${slot}${order.fasting_required ? " · fasting" : ""}${drawTag}`;
  const v3Params = [
    flat(nameField),                        // {{1}} Client (name · age/sex)
    flat(l.phone),                          // {{2}} Phone
    flat(packageName),                      // {{3}} Package (Base + <profile>)
    flat(ourCost),                          // {{4}} Our cost (to the lab)
    flat(baseTests.join(" · ")) || "—",     // {{5}} Base panel markers
    flat(groupHeader),                      // {{6}} hormones/add-ons block header
    flat(extraTests.join(" · ")) || "—",    // {{7}} hormones/add-ons markers
    flat(collectionLine),                   // {{8}} Collection (+ fasting)
    flat(`${l.address}, ${l.pincode}`),     // {{9}} Address
  ];
  // v2 (fm_lab_booking_v2): clean labelled lines incl. Package + Our cost.
  // Params can't contain newlines, so the test list is one "; "-joined line.
  const v2Params = [
    flat(nameField),                        // {{1}} Client (name · age/sex)
    flat(l.phone),                          // {{2}} Phone
    flat(packageName),                      // {{3}} Package (Base + <profile>)
    flat(`${listText}${fasting}`),          // {{4}} Tests (full itemised list)
    flat(ourCost),                          // {{5}} Our cost (to the lab)
    flat(`${l.address}, ${l.pincode}`),     // {{6}} Address
    flat(`${l.preferred_date}, ${slot}${drawTag}`),   // {{7}} Preferred collection
  ];
  // v1 (fm_lab_booking_v1): the original 5-field message — fallback while v2 is
  // awaiting Meta approval, so a booking is never left un-notified.
  const v1Params = [
    flat(nameField),
    flat(l.phone),
    flat(`${l.address}, ${l.pincode}`),
    flat(`${packageName}: ${listText}${fasting}`),
    flat(`${l.preferred_date}, ${slot}${drawTag}`),
  ];

  const postTemplate = async (to: string, templateName: string, templateParams: string[]): Promise<boolean> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const res = await fetch(`${url}/api/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": apiKey },
        body: JSON.stringify({
          phone: to,
          type: "template",
          templateName,
          templateLanguage: "en",
          templateParams,
          origin: "api",
          originRef: "lab-booking",
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        console.error(`[lab-notify] WA ${templateName} → ${to} failed HTTP ${res.status}: ${detail.slice(0, 200)}`);
        return false;
      }
      return true;
    } catch (e) {
      console.error(`[lab-notify] WA ${templateName} → ${to} threw:`, (e as Error).message);
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  // Prefer the richest approved template; fall back down the chain so a send
  // never fails just because a newer template is still pending Meta approval.
  const sendTo = async (to: string): Promise<void> => {
    if (await postTemplate(to, "fm_lab_booking_v3", v3Params)) return;
    if (await postTemplate(to, "fm_lab_booking_v2", v2Params)) return;
    await postTemplate(to, "fm_lab_booking_v1", v1Params);
  };

  // Independent sends — one bad number never blocks the others (or the webhook).
  await Promise.all(recipients.map(sendTo));
}
