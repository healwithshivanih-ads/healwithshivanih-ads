import { describe, expect, it } from "vitest";
import { decideSend, EMBARGO_UNTIL_MS, lastSend, TEST_PROFILE, type BodyAgeSummary } from "../body-age-send";
import { summaryToView } from "../body-age-report-view";

const READY: BodyAgeSummary = {
  report_no: "BA-S-900-260704",
  kind: "standard",
  outcome: "foundation",
  subject: "Your body age report is ready",
  attachment: "Body age report, Ochre, 4 July 2026.pdf",
  ready: true,
  blockers: [],
};
const BEFORE = EMBARGO_UNTIL_MS - 1;
const AFTER = EMBARGO_UNTIL_MS;
const base = { summary: READY, recordedReportNos: [] as string[], recordEmail: "buyer@example.com", coachEmail: "coach@example.com" };

describe("body age report: who a report may be emailed to", () => {
  it("the launch moment is Sat 19 Dec 2026, 20:00 in India", () => {
    expect(new Date(EMBARGO_UNTIL_MS).toISOString()).toBe("2026-12-19T14:30:00.000Z");
  });

  it("before the launch a real buyer's report is refused, even when ready and saved", () => {
    const v = decideSend({ ...base, clientId: "cl-123", nowMs: BEFORE, recordedReportNos: [READY.report_no!] });
    expect(v.ok).toBe(false);
  });

  it("the test profile's report goes to the coach's own mailbox, never the address on the record", () => {
    for (const nowMs of [BEFORE, AFTER]) {
      const v = decideSend({ ...base, clientId: TEST_PROFILE, nowMs });
      expect(v).toEqual({ ok: true, to: "coach@example.com", test: true });
    }
    expect(decideSend({ ...base, clientId: TEST_PROFILE, nowMs: BEFORE, coachEmail: null }).ok).toBe(false);
  });

  it("a report that is not ready, or was never built, is never sent", () => {
    for (const summary of [null, { ...READY, ready: false }, { ...READY, ready: undefined }, { ...READY, attachment: "" }]) {
      expect(decideSend({ ...base, clientId: TEST_PROFILE, nowMs: AFTER, summary }).ok).toBe(false);
      expect(decideSend({ ...base, clientId: "cl-123", nowMs: AFTER, summary, recordedReportNos: [READY.report_no!] }).ok).toBe(false);
    }
  });

  it("after the launch a buyer's report goes to their own email, once it is saved to their record", () => {
    const unsaved = decideSend({ ...base, clientId: "cl-123", nowMs: AFTER });
    expect(unsaved.ok).toBe(false);
    const saved = decideSend({ ...base, clientId: "cl-123", nowMs: AFTER, recordedReportNos: [READY.report_no!] });
    expect(saved).toEqual({ ok: true, to: "buyer@example.com", test: false });
    for (const recordEmail of [null, "", "not an email", "a@b", "two@x.com, three@y.com"]) {
      expect(decideSend({ ...base, clientId: "cl-123", nowMs: AFTER, recordedReportNos: [READY.report_no!], recordEmail }).ok).toBe(false);
    }
  });

  it("no refusal uses the word urgent or the internal product name", () => {
    const msgs = [
      decideSend({ ...base, clientId: "cl-123", nowMs: BEFORE }),
      decideSend({ ...base, clientId: "cl-123", nowMs: AFTER }),
      decideSend({ ...base, clientId: "cl-123", nowMs: AFTER, summary: null }),
    ].map((v) => (v.ok ? "" : v.error));
    for (const m of msgs) expect(m).not.toMatch(/urgent|rings|sequoya/i);
  });
});

describe("body age report: the card after a reload", () => {
  it("reads the newest send back from the log, and nothing from a damaged one", () => {
    expect(lastSend(null)).toBeNull();
    expect(lastSend({})).toBeNull();
    expect(lastSend([{ sent_at: 5 }, "x"])).toBeNull();
    const log = [
      { sent_at: "2027-01-03T04:00:00.000Z", to: "a@x.com", test: false },
      { sent_at: "2027-01-04T04:00:00.000Z", to: "a@x.com", test: false },
    ];
    expect(lastSend(log)?.sent_at).toBe("2027-01-04T04:00:00.000Z");
  });

  it("rebuilds the card from a past build's summary, with its send state", () => {
    const v = summaryToView("cl-900", { ...READY, pages: 18 }, true, { sent_at: "2026-11-21T06:00:00.000Z", to: "coach@example.com", test: true });
    expect(v?.ready).toBe(true);
    expect(v?.recorded).toBe(true);
    expect(v?.pdfUrl).toBe("/api/body-age-file/cl-900/BA-S-900-260704/Body%20age%20report%2C%20Ochre%2C%204%20July%202026.pdf");
    expect(v?.emailUrl).toBe("/api/body-age-file/cl-900/BA-S-900-260704/email-preview.html");
    expect(v?.sentTo).toBe("coach@example.com");
    expect(v?.sentTest).toBe(true);
    expect(summaryToView("cl-900", { ...READY, ready: undefined }, false, null)?.ready).toBe(false); // an older build: not sendable
    expect(summaryToView("cl-900", { ...READY, report_no: "../x" }, false, null)).toBeNull();
    expect(summaryToView("cl-900", null, false, null)).toBeNull();
  });
});

// ── An order for two ─────────────────────────────────────────────────────────
import { decideSendTwo, type BodyAgeTwoSummary } from "../body-age-send";
import { toBodyAgeTwoView, twoSummaryToView } from "../body-age-report-view";

const PAIR: BodyAgeTwoSummary = {
  report_no: "BA-S-101-261220-and-BA-S-102-261220",
  two: true,
  kind: "standard",
  names: "Asha and Ravi",
  client_ids: ["cl-101", "cl-102"],
  subject: "Your body age report is ready",
  attachments: ["Body age report, Asha, 20 Dec 2026.pdf", "Body age report, Ravi, 20 Dec 2026.pdf", "Body age report for two, Asha and Ravi, 20 Dec 2026.pdf"],
  people: [
    { report_no: "BA-S-101-261220", name: "Asha", outcome: "foundation" },
    { report_no: "BA-S-102-261220", name: "Ravi", outcome: "nothing" },
  ],
  session_offered_to: ["Asha"],
  ready: true,
  blockers: [],
};
const both = [["BA-S-101-261220"], ["BA-S-102-261220"]];
const pairBase = { clientIds: ["cl-101", "cl-102"], summary: PAIR, recordedReportNos: both, buyerEmail: "asha@example.com", coachEmail: "coach@example.com" };

describe("body age report for two: who it may be emailed to", () => {
  it("after the launch, with both reports saved, it goes to the buyer on the order", () => {
    expect(decideSendTwo({ ...pairBase, nowMs: AFTER })).toEqual({ ok: true, to: "asha@example.com", test: false });
  });

  it("before the launch a real pair is refused", () => {
    expect(decideSendTwo({ ...pairBase, nowMs: BEFORE }).ok).toBe(false);
  });

  it("the test pair goes to the coach's own mailbox, before and after the launch", () => {
    for (const nowMs of [BEFORE, AFTER]) {
      expect(decideSendTwo({ ...pairBase, clientIds: [TEST_PROFILE, TEST_PROFILE], recordedReportNos: [[], []], nowMs })).toEqual({
        ok: true,
        to: "coach@example.com",
        test: true,
      });
    }
  });

  it("the test profile never shares a report with a real person", () => {
    expect(decideSendTwo({ ...pairBase, clientIds: [TEST_PROFILE, "cl-102"], nowMs: AFTER }).ok).toBe(false);
  });

  it("each person's own report must be saved to their own record", () => {
    for (const recorded of [[["BA-S-101-261220"], []], [[], ["BA-S-102-261220"]], [["BA-S-102-261220"], ["BA-S-101-261220"]]]) {
      expect(decideSendTwo({ ...pairBase, recordedReportNos: recorded, nowMs: AFTER }).ok).toBe(false);
    }
  });

  it("a pair that is not ready, is not a pair, or is missing a PDF never goes", () => {
    for (const summary of [{ ...PAIR, ready: false }, { ...PAIR, two: false }, { ...PAIR, attachments: PAIR.attachments!.slice(0, 2) }, null]) {
      expect(decideSendTwo({ ...pairBase, summary, nowMs: AFTER }).ok).toBe(false);
    }
  });

  it("needs a usable buyer email and exactly two records", () => {
    expect(decideSendTwo({ ...pairBase, buyerEmail: "not an email", nowMs: AFTER }).ok).toBe(false);
    expect(decideSendTwo({ ...pairBase, clientIds: ["cl-101"], nowMs: AFTER }).ok).toBe(false);
  });
});

describe("body age report for two: what the order card shows", () => {
  it("links each person's PDF, the page for two and the email preview under the first person", () => {
    const v = twoSummaryToView("cl-101", PAIR, true, null)!;
    expect(v.pdfs.map((p) => p.label)).toEqual(["Asha: own report", "Ravi: own report", "Page for two"]);
    expect(v.pdfs.every((p) => p.url.startsWith(`/api/body-age-file/cl-101/${PAIR.report_no}/`))).toBe(true);
    expect(v.offeredTo).toEqual(["Asha"]);
    expect(v.emailUrl).toBe(`/api/body-age-file/cl-101/${PAIR.report_no}/email-preview.html`);
  });

  it("reads the script's answer for two the same way", () => {
    const dir = `/plans/clients/cl-101/files/body-age/${PAIR.report_no}`;
    const v = toBodyAgeTwoView("cl-101", "standard", {
      ok: true,
      ready: false,
      blockers: ["1 sentence group(s) are drafts"],
      drafts: ["two.alike.other"],
      report: { report_no: PAIR.report_no, names: "Asha and Ravi", session_offered_to: ["Asha"] },
      files: {
        people: PAIR.attachments!.slice(0, 2).map((a, i) => ({ name: ["Asha", "Ravi"][i], pdf: `${dir}/${a}` })),
        pdf: `${dir}/${PAIR.attachments![2]}`,
        email_preview: `${dir}/email-preview.html`,
      } as unknown as Record<string, string>,
    });
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.ready).toBe(false);
    expect(v.drafts).toEqual(["two.alike.other"]);
    expect(v.pdfs).toHaveLength(3);
    expect(v.reportNo).toBe(PAIR.report_no);
  });

  it("a single person's summary is not read as a pair", () => {
    expect(twoSummaryToView("cl-101", { ...PAIR, two: undefined }, true, null)).toBeNull();
  });
});
