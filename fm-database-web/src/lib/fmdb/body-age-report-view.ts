/**
 * What the coach card shows after `scripts/body-age-report.py` has run: the shim's JSON turned into links the
 * browser can open. Pure (no fs, no server-only), so the card and the tests can both import it.
 *
 * The script writes DRAFT files next to the person's record and never emails anyone. `ready: false` means do
 * not send; `blockers` says why in the coach's words.
 */

import type { BodyAgeSummary, BodyAgeTwoSummary, SendLogEntry } from "./body-age-send";

export type BodyAgeKind = "standard" | "deeper";

export interface BodyAgeShimResult {
  ok: boolean;
  error?: string | null;
  ready?: boolean;
  blockers?: string[];
  drafts?: string[];
  warnings?: string[];
  soon?: string[];
  report?: Record<string, unknown>;
  files?: Record<string, string>;
  pages?: number | null;
  recorded?: boolean;
}

export interface BodyAgeView {
  ok: true;
  ready: boolean;
  blockers: string[];
  warnings: string[];
  /** Results at the strongest level: the report asks them to see a doctor in the next day or two. */
  soon: string[];
  reportNo: string;
  kind: BodyAgeKind;
  outcome: string;
  pages: number | null;
  recorded: boolean;
  pdfUrl: string | null;
  emailUrl: string | null;
  pdfName: string | null;
  /** When this report was last emailed (ISO), and to which address. Null = never sent. */
  sentAt: string | null;
  sentTo: string | null;
  /** True when that send was a test copy to the coach's own mailbox. */
  sentTest: boolean;
}

export type BodyAgeResult = BodyAgeView | { ok: false; error: string };

const SAFE_ID = /^[\w-]+$/;
// The PDF is named as the buyer will see the attachment ("Body age report, Name, 4 July 2026.pdf"): spaces and
// commas are fine, a slash or a leading dot is not.
const SAFE_NAME = /^\w[\w .,'()-]*$/;

/** The link for one file of one report, or null when any part is not a plain name. */
export function bodyAgeFileUrl(clientId: string, reportNo: string, filePath: string | undefined): string | null {
  if (!filePath) return null;
  const name = filePath.split("/").pop() ?? "";
  if (!SAFE_ID.test(clientId) || !SAFE_ID.test(reportNo) || !SAFE_NAME.test(name) || name.includes("..")) return null;
  return `/api/body-age-file/${clientId}/${reportNo}/${encodeURIComponent(name)}`;
}

export function toBodyAgeView(clientId: string, kind: BodyAgeKind, raw: BodyAgeShimResult): BodyAgeResult {
  if (!raw || raw.ok !== true) {
    return { ok: false, error: (raw && raw.error) || "the report could not be built" };
  }
  const files = raw.files ?? {};
  // The files sit in <person>/files/body-age/<report no>/, so the folder name IS the report number.
  const anyFile = files.html || files.pdf || files.email_html || "";
  const reportNo = anyFile.split("/").slice(-2, -1)[0] ?? "";
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  return {
    ok: true,
    ready: raw.ready === true,
    blockers: raw.blockers ?? [],
    warnings: raw.warnings ?? [],
    soon: raw.soon ?? [],
    reportNo,
    kind,
    outcome: str(raw.report?.outcome),
    pages: typeof raw.pages === "number" ? raw.pages : null,
    recorded: raw.recorded === true,
    pdfUrl: bodyAgeFileUrl(clientId, reportNo, files.pdf),
    emailUrl: bodyAgeFileUrl(clientId, reportNo, files.email_preview ?? files.email_html),
    pdfName: files.pdf ? (files.pdf.split("/").pop() ?? null) : null,
    sentAt: null,
    sentTo: null,
    sentTest: false,
  };
}

/** The outcome in the coach's words. */
export function outcomeLabel(outcome: string): string {
  switch (outcome) {
    case "nothing":
      return "Everything steady: no session offered";
    case "self":
      return "Things they can work on themselves: no session offered";
    case "foundation":
      return "Offers the Foundation session";
    case "doctor_only":
      return "Doctor first: no session offered";
    case "doctor_soon":
      return "See a doctor in the next day or two: no session offered";
    default:
      return outcome || "unknown";
  }
}

/** The same card view, rebuilt from the report.json a past build left behind (so the card can show the last
 *  report, and whether it was sent, without building again). Null when the summary is not a usable report. */
export function summaryToView(
  clientId: string,
  s: BodyAgeSummary | null,
  recorded: boolean,
  last: SendLogEntry | null,
): BodyAgeView | null {
  if (!s || !s.report_no || !SAFE_ID.test(s.report_no) || (s.kind !== "standard" && s.kind !== "deeper")) return null;
  const pdfUrl = s.attachment ? bodyAgeFileUrl(clientId, s.report_no, s.attachment) : null;
  return {
    ok: true,
    ready: s.ready === true,
    blockers: s.blockers ?? [],
    warnings: s.warnings ?? [],
    soon: [],
    reportNo: s.report_no,
    kind: s.kind,
    outcome: typeof s.outcome === "string" ? s.outcome : "",
    pages: typeof s.pages === "number" ? s.pages : null,
    recorded,
    pdfUrl,
    emailUrl: bodyAgeFileUrl(clientId, s.report_no, "email-preview.html"),
    pdfName: pdfUrl ? (s.attachment ?? null) : null,
    sentAt: last?.sent_at ?? null,
    sentTo: last?.to ?? null,
    sentTest: last?.test === true,
  };
}

// ── An order for two ─────────────────────────────────────────────────────────

export interface BodyAgeTwoView {
  ok: true;
  ready: boolean;
  blockers: string[];
  /** Sentence groups Shivani has not approved yet (wording keys). */
  drafts: string[];
  warnings: string[];
  soon: string[];
  /** The pair's report number: the folder under the first person's files/body-age/. */
  reportNo: string;
  kind: BodyAgeKind;
  /** "R. and M." */
  names: string;
  /** Whose report offers the Foundation session, by name. */
  offeredTo: string[];
  recorded: boolean;
  /** Each person's own PDF, then the page for two. */
  pdfs: { label: string; url: string }[];
  emailUrl: string | null;
  sentAt: string | null;
  sentTo: string | null;
  sentTest: boolean;
}

export type BodyAgeTwoResult = BodyAgeTwoView | { ok: false; error: string };

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const fileName = (p: unknown): string => (typeof p === "string" ? (p.split("/").pop() ?? "") : "");

function pdfLinks(ownerId: string, reportNo: string, names: string[], files: string[]): { label: string; url: string }[] {
  const out: { label: string; url: string }[] = [];
  files.forEach((f, i) => {
    const url = bodyAgeFileUrl(ownerId, reportNo, f);
    if (!url) return;
    out.push({ label: i < 2 ? `${names[i] || `Person ${i + 1}`}: own report` : "Page for two", url });
  });
  return out;
}

/** The shim's answer for an order for two, as the order card shows it. `ownerId` is the first person's id. */
export function toBodyAgeTwoView(ownerId: string, kind: BodyAgeKind, raw: BodyAgeShimResult & { files?: unknown }): BodyAgeTwoResult {
  if (!raw || raw.ok !== true) return { ok: false, error: (raw && raw.error) || "the report could not be built" };
  const report = (raw.report ?? {}) as Record<string, unknown>;
  const files = (raw.files ?? {}) as Record<string, unknown>;
  const reportNo = typeof report.report_no === "string" ? report.report_no : "";
  const people = Array.isArray(files.people) ? (files.people as Record<string, unknown>[]) : [];
  const names = people.map((p) => (typeof p?.name === "string" ? p.name : ""));
  const pdfFiles = [...people.map((p) => fileName(p?.pdf)), fileName(files.pdf)].filter(Boolean);
  return {
    ok: true,
    ready: raw.ready === true,
    blockers: raw.blockers ?? [],
    drafts: raw.drafts ?? [],
    warnings: raw.warnings ?? [],
    soon: raw.soon ?? [],
    reportNo,
    kind,
    names: typeof report.names === "string" ? report.names : names.join(" and "),
    offeredTo: strs(report.session_offered_to),
    recorded: raw.recorded === true,
    pdfs: pdfFiles.length === 3 ? pdfLinks(ownerId, reportNo, names, pdfFiles) : [],
    emailUrl: bodyAgeFileUrl(ownerId, reportNo, fileName(files.email_preview ?? files.email_html) || undefined),
    sentAt: null,
    sentTo: null,
    sentTest: false,
  };
}

/** The same view rebuilt from the report.json a past build left (so the card shows the last pair and whether it went). */
export function twoSummaryToView(
  ownerId: string,
  s: BodyAgeTwoSummary | null,
  recorded: boolean,
  last: SendLogEntry | null,
): BodyAgeTwoView | null {
  if (!s || s.two !== true || !s.report_no || !SAFE_ID.test(s.report_no) || (s.kind !== "standard" && s.kind !== "deeper")) return null;
  const names = (s.people ?? []).map((p) => (typeof p?.name === "string" ? p.name : ""));
  const files = strs(s.attachments);
  return {
    ok: true,
    ready: s.ready === true,
    blockers: s.blockers ?? [],
    drafts: s.drafts ?? [],
    warnings: s.warnings ?? [],
    soon: [],
    reportNo: s.report_no,
    kind: s.kind,
    names: s.names ?? names.join(" and "),
    offeredTo: strs(s.session_offered_to),
    recorded,
    pdfs: files.length === 3 ? pdfLinks(ownerId, s.report_no, names, files) : [],
    emailUrl: bodyAgeFileUrl(ownerId, s.report_no, "email-preview.html"),
    sentAt: last?.sent_at ?? null,
    sentTo: last?.to ?? null,
    sentTest: last?.test === true,
  };
}
