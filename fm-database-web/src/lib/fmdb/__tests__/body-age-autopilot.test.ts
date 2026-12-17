import { describe, expect, it } from "vitest";
import { coachTasks, followupTasks, labIds, needsBuild, reportDue } from "../body-age-autopilot";
import type { BodyAgeOrder } from "../body-age-orders";

const base = {
  order_id: "ba-20270105-ab12cd34",
  kind: "body_age_report",
  report_kind: "deeper",
  people: [
    { full_name: "Asha Rao", date_of_birth: "1980-03-02", sex: "F", email: "asha@example.com", phone: "9820000000" },
    { full_name: "Ravi Rao", date_of_birth: "1978-11-20", sex: "M", email: "", phone: "9820000001" },
  ],
  visit: { address: "x", pincode: "400050", preferred_date: "2027-01-08", preferred_slot: "morning", notes: "" },
  amount_inr: 17999,
  status: "paid",
  test: false,
  access_key: "k",
  consent_at: "",
  consent_version: "",
  created_at: "2027-01-05T05:00:00Z",
  client_ids: ["cl-950", "cl-951"],
} as unknown as BodyAgeOrder;
const order = (over: Partial<BodyAgeOrder>): BodyAgeOrder => ({ ...base, ...over });
const built = { report_no: "r1", ready: true, blockers: [], soon: [], at: "2027-01-06T00:00:00Z", for_collected: "2027-01-04" };

describe("what the coach is asked", () => {
  it("asks for a wallet top-up once, with the amount", () => {
    const o = order({ wallet_short: { inr: 2108, since: "" } });
    const [t] = coachTasks(o);
    expect(t.key).toBe("wallet:2108");
    expect(t.what).toContain("₹2,108");
    expect(coachTasks({ ...o, coach_asked: { "wallet:2108": "x" } })).toEqual([]);
  });

  it("asks for approval of a ready report, with the approve link, and never after it went", () => {
    const o = order({ status: "results_in", collected_on: "2027-01-04", report_built: built });
    const [t] = coachTasks(o);
    expect(t.key).toBe("approve:r1");
    // The phone page, behind the phone login: the dashboard page is Basic auth, which a phone cannot pass (17 Dec 2026).
    expect(t.link).toMatch(/\/m\/report-orders\/ba-20270105-ab12cd34\/approve$/);
    expect(coachTasks({ ...o, report_built: { ...built, sent_at: "y" } })).toEqual([]);
    expect(coachTasks({ ...o, status: "report_sent" })).toEqual([]);
  });

  it("says why a report that is not ready cannot go", () => {
    const [t] = coachTasks(order({ status: "results_in", report_built: { ...built, ready: false, blockers: ["no personal Foundation link"] } }));
    expect(t.key).toBe("blocked:r1");
    expect(t.what).toContain("no personal Foundation link");
  });

  it("never asks about a test order, and template blanks have no new lines", () => {
    expect(coachTasks(order({ test: true, wallet_short: { inr: 5, since: "" } }))).toEqual([]);
    const [t] = coachTasks(order({ status: "results_in", report_built: { ...built, ready: false, blockers: ["a\nb"] } }));
    expect(t.what).not.toMatch(/\n/);
  });
});

describe("building and the mailbox", () => {
  it("builds once per set of results, and not while a build runs", () => {
    const now = Date.parse("2027-01-06T10:00:00Z");
    const o = order({ status: "results_in", collected_on: "2027-01-04" });
    expect(needsBuild(o, now)).toBe(true);
    expect(needsBuild({ ...o, report_building_at: "2027-01-06T09:55:00Z" }, now)).toBe(false);
    expect(needsBuild({ ...o, report_building_at: "2027-01-06T09:00:00Z" }, now)).toBe(true);
    expect(needsBuild({ ...o, report_built: built }, now)).toBe(false);
    expect(needsBuild({ ...o, report_built: { ...built, for_collected: "2027-01-01" } }, now)).toBe(true);
  });

  it("reads the laboratory's order numbers out of the chat's note", () => {
    expect(labIds(order({ lab_order_id: "VL485DB6 (Vandana) + VLA44968 (Vinodchandra)" }))).toEqual(["VL485DB6", "VLA44968"]);
  });

  it("looks for the report email only from the visit day on", () => {
    const o = order({ status: "booked", booked_for: "2027-01-08", lab_order_id: "VL485DB6" });
    expect(reportDue(o, "2027-01-07")).toBe(false);
    expect(reportDue(o, "2027-01-08")).toBe(true);
    expect(reportDue({ ...o, status: "results_in" }, "2027-01-09")).toBe(false);
  });
});

describe("the after-report reminders (17 Dec 2026)", () => {
  const due = [
    { order_id: "ba-20270105-ab12cd34", kind: "credit" as const, code: "aa11bb22" },
    { order_id: "ba-other-0000", kind: "retest" as const, code: "cc33dd44" },
  ];
  it("asks her once per draft, with the phone link for that reminder, and only for its own order", () => {
    const o = order({ status: "report_sent" });
    const [t, ...rest] = followupTasks(o, due);
    expect(rest).toEqual([]);
    expect(t.key).toBe("followup:credit:aa11bb22");
    expect(t.link).toMatch(/\/m\/report-orders\/ba-20270105-ab12cd34\/followup\/credit$/);
    expect(t.what).not.toMatch(/\n/);
    expect(followupTasks({ ...o, coach_asked: { "followup:credit:aa11bb22": "x" } }, due)).toEqual([]);
  });
});
