/**
 * POST /api/cron/publish-health — hourly: can a change on the Mac reach the
 * client app on Fly? Emails the coach when it can't (publish-health.ts says
 * why this exists: on 29 Dec 2026 an expired Fly sign-in stalled the sync and
 * left a merged menu fix undeployed, and nobody was told).
 *
 * Mac only (the cron runner is the Mac's fm-coach-cron). It reads; the only
 * thing it writes is a tiny probe file into the staging folder, so the next run
 * can check the sync delivered it to Fly.
 *
 * Auth: x-cron-secret must match CRON_SECRET — same as all /api/cron/* routes.
 */
import { NextRequest, NextResponse } from "next/server";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import nodemailer from "nodemailer";
import { getPlansRoot } from "@/lib/fmdb/paths";
import {
  decidePublishEmail,
  EMPTY_PUBLISH_STATE,
  evaluatePublish,
  type PublishFacts,
  type PublishProblem,
  type PublishState,
} from "@/lib/fmdb/publish-health";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const APP = process.env.FLY_APP || "theochretree-coach";
const HOME = os.homedir();
const FLYCTL = process.env.FLYCTL || path.join(HOME, ".fly/bin/flyctl");
const MUTAGEN = process.env.MUTAGEN || "/opt/homebrew/bin/mutagen";
const STAGING = process.env.FMDB_STAGING_DIR || path.join(HOME, "fm-plans-staging");
const FLY_STAGING = process.env.FLY_STAGING_DIR || "/data/fm-plans-staging";
const REPO = process.env.FMDB_REPO_ROOT || path.resolve(process.cwd(), "..");
const PROBE = "_publish_probe.json";
/** What the Fly image serves. Mac-only code (cron runner, scripts, the coach
 *  pages behind FLY_INTAKE_ONLY), tests and docs are left out, so a coach-only
 *  change does not read as "a fix waiting to go live". */
const APP_PATHS = [
  "fm-database-web/src",
  "fm-database-web/public",
  "fm-database-web/package.json",
  "fm-database-web/next.config.ts",
  "Dockerfile",
  "fly.toml",
  ".dockerignore",
  ":(exclude,glob)**/*.test.ts",
  ":(exclude,glob)**/*.test.tsx",
  ":(exclude,glob)**/__tests__/**",
  ":(exclude)fm-database-web/src/app/(v2)",
];
const STATE_FILE = () => path.join(getPlansRoot(), "_publish_health.json");

function run(cmd: string, args: string[], timeout = 60_000): Promise<{ rc: number | null; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 4_000_000, env: { ...process.env, HOME } }, (err, stdout, stderr) => {
      const out = `${stdout ?? ""}${stderr ?? ""}`;
      if (!err) return resolve({ rc: 0, out });
      const e = err as NodeJS.ErrnoException & { code?: number | string; killed?: boolean };
      resolve({ rc: e.killed ? null : typeof e.code === "number" ? e.code : 1, out: out || String(e.message) });
    });
  });
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

async function gather(state: { probeSince?: string }): Promise<PublishFacts> {
  const now = new Date().toISOString();
  const [auth, cert, mut] = await Promise.all([
    run(FLYCTL, ["auth", "whoami"], 30_000),
    run("/usr/bin/ssh-keygen", ["-L", "-f", path.join(HOME, ".ssh/fly_id-cert.pub")], 10_000),
    run(MUTAGEN, ["sync", "list", "--long", "fm-plans"], 30_000),
  ]);

  // What Fly holds of the probe the Mac wrote on earlier runs.
  let probeOnFly: string | null = null;
  if (auth.rc === 0) {
    const r = await run(FLYCTL, ["ssh", "console", "-a", APP, "-C", `cat ${FLY_STAGING}/${PROBE}`], 90_000);
    const m = r.out.match(/\{"at":"([^"]+)"\}/);
    if (m) probeOnFly = m[1];
  }
  // Then write this run's probe for the next run to look for.
  await fs.writeFile(path.join(STAGING, PROBE), JSON.stringify({ at: now }), "utf8").catch(() => {});

  // Latest complete release, and client-app commits on main.
  let releaseAt: string | null = null;
  if (auth.rc === 0) {
    const r = await run(FLYCTL, ["releases", "-a", APP, "--json"], 60_000);
    try {
      const rel = (JSON.parse(r.out.slice(r.out.indexOf("["))) as { Status?: string; CreatedAt?: string }[])
        .filter((x) => x.Status === "complete" && x.CreatedAt)
        .map((x) => x.CreatedAt!)
        .sort();
      releaseAt = rel.length ? rel[rel.length - 1] : null;
    } catch {
      /* unknown — the deploy check is skipped */
    }
  }
  await run("/usr/bin/git", ["-C", REPO, "fetch", "-q", "origin", "main"], 60_000);
  const log = await run("/usr/bin/git", [
    "-C", REPO, "log", "origin/main", "--since=21.days", "--format=%H%x09%cI%x09%s",
    "--", ...APP_PATHS,
  ]);
  const appCommits =
    log.rc === 0
      ? log.out.split("\n").filter(Boolean).map((l) => {
          const [sha, at, ...rest] = l.split("\t");
          return { sha, at, subject: rest.join("\t") };
        })
      : [];

  return {
    flyAuthRc: auth.rc,
    flyAuthOut: auth.out,
    certInfo: cert.rc === 0 ? cert.out : "",
    mutagenRc: mut.rc,
    mutagenOut: mut.out,
    probeOnFly,
    probeSince: state.probeSince ?? null,
    releaseAt,
    appCommits,
    now,
  };
}

async function email(subject: string, problems: PublishProblem[], cleared: string[]): Promise<boolean> {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) return false;
  const to = process.env.COACH_DIGEST_EMAIL || user;
  const rows = problems
    .map(
      (p) =>
        `<li style="margin-bottom:10px;"><strong>${esc(p.detail)}</strong>` +
        `<pre style="background:#f2efe9;padding:10px;border-radius:8px;white-space:pre-wrap;margin:6px 0 0;">${esc(p.fix)}</pre></li>`,
    )
    .join("");
  const ok = cleared.length ? `<p>Fixed since the last alert: ${esc(cleared.join(", "))}.</p>` : "";
  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.55;color:#2b2d42;">
    ${problems.length ? `<p style="background:#c1121f;color:#fff;padding:10px 14px;border-radius:8px;font-weight:600;">Changes are not reaching the client app.</p><ul>${rows}</ul>` : ""}
    ${ok}
    <p style="color:#8d99ae;font-size:12px;margin-top:20px;">Automated publish watchdog (hourly).</p></div>`;
  try {
    await nodemailer.createTransport({ service: "gmail", auth: { user, pass } }).sendMail({
      from: `${process.env.COACH_NAME || "Shivani Hari"} <${user}>`,
      to,
      subject,
      text: [...problems.map((p) => `${p.detail}\n  ${p.fix}`), cleared.length ? `Fixed: ${cleared.join(", ")}` : ""].filter(Boolean).join("\n\n"),
      html,
    });
    return true;
  } catch (e) {
    console.error("[publish-health] email failed:", e);
    return false;
  }
}

export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET || "";
  if (!secret || req.headers.get("x-cron-secret") !== secret) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (process.env.FLY_APP_NAME) return NextResponse.json({ skipped: "runs on the Mac only" });

  let saved: PublishState & { probeSince?: string } = { ...EMPTY_PUBLISH_STATE };
  try {
    saved = { ...EMPTY_PUBLISH_STATE, ...JSON.parse(await fs.readFile(STATE_FILE(), "utf8")) };
  } catch {
    /* first run */
  }
  const facts = await gather(saved);
  const problems = evaluatePublish(facts);
  const { email: toSend, cleared, next } = decidePublishEmail(saved, problems, facts.now);

  let emailed = false;
  if (toSend.length || cleared.length) {
    const subject = toSend.length
      ? `⚠️ Client app not updating: ${toSend.map((p) => p.key.replace("_", " ")).join(", ")}`
      : "✓ Client app updating again";
    emailed = await email(subject, toSend, cleared);
    if (!emailed) {
      // keep the old "emailed" marks so the alert is retried next run
      for (const p of toSend) delete next.emailed[p.key];
      for (const k of cleared) next.emailed[k] = saved.emailed[k];
    }
  }
  const state = { ...next, probeSince: saved.probeSince ?? facts.now };
  await fs.writeFile(STATE_FILE(), JSON.stringify(state, null, 2), "utf8").catch(() => {});

  return NextResponse.json({
    problems: problems.length,
    keys: problems.map((p) => p.key),
    emailed,
    releaseAt: facts.releaseAt,
    probeOnFly: facts.probeOnFly,
  });
}
