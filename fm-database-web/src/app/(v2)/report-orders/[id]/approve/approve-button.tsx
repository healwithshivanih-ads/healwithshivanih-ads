"use client";

import { useState } from "react";

export function ApproveButton({ orderId, reportNo }: { orderId: string; reportNo: string }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string[]>([]);
  const [error, setError] = useState("");
  const go = async () => {
    setBusy(true);
    setError("");
    try {
      const { approveBodyAgeReport } = await import("@/lib/server-actions/body-age-approve");
      const out = await approveBodyAgeReport(orderId, reportNo);
      if (!out.ok) throw new Error(out.error);
      setSaid(out.said);
    } catch (e) {
      setError(e instanceof Error ? e.message : "It did not go.");
    } finally {
      setBusy(false);
    }
  };
  if (said.length) return <ul className="list-disc pl-5">{said.map((s) => <li key={s}>{s}</li>)}</ul>;
  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={go}
        disabled={busy}
        className="w-full rounded-lg bg-emerald-700 px-4 py-3 text-base font-semibold text-white disabled:opacity-50"
      >
        {busy ? "Sending…" : "Approve and send"}
      </button>
      {error && <p className="text-red-700">{error}</p>}
    </div>
  );
}
