/**
 * Building and sending a report for two, over a temp plans root, with the script, the order store and the mailer
 * mocked. Nothing is ever emailed by this test.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Mail = { to: string; clientId?: string; subject: string; attachments?: { filename: string; cid?: string }[] };
const outbox: Mail[] = [];
vi.mock("@/app/api/email/actions", () => ({
  sendClientEmailAction: async (m: Mail) => {
    outbox.push(m);
    return { ok: true };
  },
}));
vi.mock("@/lib/fmdb/mail-from", () => ({ clientMailer: () => ({ user: "coach@example.com", pass: "x", from: "Coach <coach@example.com>", personal: true }) }));

const NO_A = "BA-S-900-260704";
const PAIR_NO = `${NO_A}-and-${NO_A}`;
const PDFS = ["Body age report, R., 4 July 2026.pdf", "Body age report, M., 4 July 2026.pdf", "Body age report for two, R. and M., 4 July 2026.pdf"];

const shimCalls: Record<string, unknown>[] = [];
vi.mock("@/lib/fmdb/shim", () => ({
  runShim: async (_s: string, p: Record<string, unknown>) => {
    shimCalls.push(p);
    const dir = path.join(process.env.FMDB_PLANS_DIR!, "clients", "cl-900", "files", "body-age", PAIR_NO);
    return {
      ok: true,
      ready: true,
      blockers: [],
      drafts: [],
      warnings: [],
      report: { report_no: PAIR_NO, names: "R. and M.", session_offered_to: ["R."], people: [{ outcome: "foundation" }, { outcome: "nothing" }] },
      files: { people: [{ name: "R.", pdf: path.join(dir, PDFS[0]) }, { name: "M.", pdf: path.join(dir, PDFS[1]) }], pdf: path.join(dir, PDFS[2]), email_preview: path.join(dir, "email-preview.html") },
      recorded: p.record === true,
    };
  },
}));
vi.mock("./app-token", () => ({ ensureClientAppToken: async () => ({ ok: true, token: "t".repeat(20) }) }));
vi.mock("./foundation-session", () => ({ startFoundationSession: async () => ({ ok: true }) }));

let order: Record<string, unknown> | null = null;
vi.mock("@/lib/fmdb/body-age-orders", () => ({ loadBodyAgeOrder: async () => order }));

import { buildBodyAgeReportForTwo, latestBodyAgeReportForTwo, sendBodyAgeReportForTwo } from "./body-age-report";

let root: string;
let prev: string | undefined;

function testOrder(extra: Record<string, unknown> = {}) {
  return {
    order_id: "ba-20261210-abcdef12",
    report_kind: "standard",
    test: true,
    status: "results_in",
    people: [
      { full_name: "Ochre Test", email: "buyer@example.com" },
      { full_name: "Ochre Partner", email: "partner@example.com" },
    ],
    client_ids: ["cl-900", "cl-900"],
    ...extra,
  };
}

function writePair(ready = true) {
  const dir = path.join(root, "clients", "cl-900", "files", "body-age", PAIR_NO);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "report.json"),
    JSON.stringify({
      report_no: PAIR_NO,
      two: true,
      kind: "standard",
      names: "R. and M.",
      client_ids: ["cl-900", "cl-900"],
      subject: "Your body age report is ready",
      attachments: PDFS,
      people: [{ report_no: NO_A, name: "R." }, { report_no: NO_A, name: "M." }],
      session_offered_to: ["R."],
      ready,
      blockers: [],
    }),
  );
  for (const n of ["email.html", "ring-1.png", "ring-2.png", "mark.png", ...PDFS]) fs.writeFileSync(path.join(dir, n), "bytes");
  return dir;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "body-age-two-"));
  prev = process.env.FMDB_PLANS_DIR;
  process.env.FMDB_PLANS_DIR = root;
  fs.mkdirSync(path.join(root, "clients", "cl-900"), { recursive: true });
  fs.writeFileSync(path.join(root, "clients", "cl-900", "client.yaml"), yaml.dump({ client_id: "cl-900", display_name: "Ochre Test", email: "buyer@example.com" }));
  outbox.length = 0;
  shimCalls.length = 0;
  order = testOrder();
});
afterEach(() => {
  if (prev === undefined) delete process.env.FMDB_PLANS_DIR;
  else process.env.FMDB_PLANS_DIR = prev;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("report for two", () => {
  it("a test order builds from the order with two names and made-up results for the second, and never records", async () => {
    const out = await buildBodyAgeReportForTwo("ba-20261210-abcdef12", true);
    expect(out.ok).toBe(true);
    expect(shimCalls).toHaveLength(1);
    const p = shimCalls[0];
    expect(p.client_ids).toEqual(["cl-900", "cl-900"]);
    expect(p.kind).toBe("standard");
    expect(p.record).toBe(false);
    expect(p.names).toEqual(["R.", "M."]); // both buyers are "Ochre …", so the fallback names keep the pair apart
    expect((p.invented as unknown[])[0]).toBeNull();
    if (out.ok) expect(out.pdfs.map((x) => x.label)).toEqual(["R.: own report", "M.: own report", "Page for two"]);
  });

  it("refuses an order for one person, or one without its two records", async () => {
    order = testOrder({ people: [{ full_name: "Solo", email: "s@example.com" }] });
    expect((await buildBodyAgeReportForTwo("ba-20261210-abcdef12")).ok).toBe(false);
    order = testOrder({ client_ids: ["cl-900"] });
    expect((await buildBodyAgeReportForTwo("ba-20261210-abcdef12")).ok).toBe(false);
    order = testOrder({ client_ids: ["cl-900", "cl-102"], test: false });
    expect((await buildBodyAgeReportForTwo("ba-20261210-abcdef12")).ok).toBe(false);
    expect(shimCalls).toHaveLength(0);
  });

  it("sends the test pair as one email to the coach: both rings and the mark inline, all three PDFs, and reads Sent after", async () => {
    const dir = writePair();
    const out = await sendBodyAgeReportForTwo("ba-20261210-abcdef12", PAIR_NO);
    expect(out.ok).toBe(true);
    expect(outbox).toHaveLength(1);
    expect(outbox[0].to).toBe("coach@example.com");
    expect(outbox[0].attachments?.map((a) => [a.filename, a.cid ?? null])).toEqual([
      ["ring-1.png", "ring1"],
      ["ring-2.png", "ring2"],
      ["mark.png", "mark"],
      ...PDFS.map((n) => [n, null]),
    ]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "sent.json"), "utf8"))[0].test).toBe(true);
    const again = await latestBodyAgeReportForTwo("ba-20261210-abcdef12");
    expect(again?.sentTo).toBe("coach@example.com");
    expect(again?.reportNo).toBe(PAIR_NO);
  });

  it("never sends a pair that is not ready", async () => {
    writePair(false);
    expect((await sendBodyAgeReportForTwo("ba-20261210-abcdef12", PAIR_NO)).ok).toBe(false);
    expect(outbox).toHaveLength(0);
  });

  it("the last pair for one order is not shown on another pair's order", async () => {
    writePair();
    order = testOrder({ client_ids: ["cl-900", "cl-900"] });
    expect(await latestBodyAgeReportForTwo("ba-20261210-abcdef12")).not.toBeNull();
    fs.writeFileSync(
      path.join(root, "clients", "cl-900", "files", "body-age", PAIR_NO, "report.json"),
      JSON.stringify({ report_no: PAIR_NO, two: true, kind: "standard", client_ids: ["cl-900", "cl-555"] }),
    );
    expect(await latestBodyAgeReportForTwo("ba-20261210-abcdef12")).toBeNull();
  });
});

describe("report for two: the test pair", () => {
  it("never reads as saved, even when the test profile's record lists that report number", async () => {
    fs.writeFileSync(
      path.join(root, "clients", "cl-900", "client.yaml"),
      yaml.dump({ client_id: "cl-900", display_name: "Ochre Test", body_age_reports: [{ report_no: NO_A }] }),
    );
    writePair();
    expect((await latestBodyAgeReportForTwo("ba-20261210-abcdef12"))?.recorded).toBe(false);
  });
});
