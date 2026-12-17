"use client";

import { useState } from "react";

export function SendFollowupButton({ orderId, kind, code }: { orderId: string; kind: string; code: string }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  const go = async () => {
    setBusy(true);
    try {
      const { sendBodyAgeFollowup } = await import("@/lib/server-actions/body-age-followup");
      setSaid((await sendBodyAgeFollowup(orderId, kind, code)).said);
    } catch (e) {
      setSaid(e instanceof Error ? e.message : "It did not go.");
    } finally {
      setBusy(false);
    }
  };
  if (said) return <p>{said}</p>;
  return (
    <button
      type="button"
      onClick={go}
      disabled={busy}
      className="w-full rounded-lg bg-emerald-700 px-4 py-3 text-base font-semibold text-white disabled:opacity-50"
    >
      {busy ? "Sending…" : "Approve and send"}
    </button>
  );
}
