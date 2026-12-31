/**
 * Publish watchdog — can a change on the Mac actually reach the client app?
 *
 * Four things sit between "fixed" and "live", and each one fails silently:
 *
 *   1. the Fly sign-in (flyctl auth) — expires; then the SSH cert stops renewing
 *   2. the Fly SSH cert Mutagen uses — lives 72h; refreshed daily only while (1) works
 *   3. the Mutagen session "fm-plans" — Mac staging → Fly volume
 *   4. the deploy — a client-app fix merged into main does nothing until deployed
 *
 * On 29 Dec 2026 (1) had expired: PR #353 (the menu fix for cl-911) sat merged
 * but undeployed, and the fm-plans sync stalled, so his re-ordered menu could
 * not reach Fly either. Nobody was told: the refresh job only posted a desktop
 * notification. This module decides what is wrong; the cron route
 * (/api/cron/publish-health) gathers the facts and emails the coach.
 *
 * Pure functions only.
 */

export type PublishKey = "fly_auth" | "fly_cert" | "sync" | "sync_stalled" | "undeployed";

export interface PublishProblem {
  key: PublishKey;
  detail: string;
  fix: string;
}

export interface PublishFacts {
  /** `flyctl auth whoami` exit code (null = could not run / timed out) */
  flyAuthRc: number | null;
  flyAuthOut: string;
  /** `ssh-keygen -L -f ~/.ssh/fly_id-cert.pub` output ("" when missing) */
  certInfo: string;
  /** `mutagen sync list --long fm-plans` */
  mutagenRc: number | null;
  mutagenOut: string;
  /** ISO time of the newest probe the Mac wrote that Fly can read back
   *  (null = Fly has none / could not be read) */
  probeOnFly: string | null;
  /** when the Mac first started writing probes (so a fresh install does not
   *  alarm before the first one has had time to arrive) */
  probeSince: string | null;
  /** latest complete Fly release */
  releaseAt: string | null;
  /** commits on origin/main touching the client app, newest first */
  appCommits: { sha: string; at: string; subject: string }[];
  now: string;
}

const HOUR = 3_600_000;
/** cert hours left below which we warn: the daily refresh has missed a day */
export const CERT_WARN_HOURS = 36;
/** probe older than this on Fly = the sync is not delivering */
export const PROBE_STALE_HOURS = 3;
/** a merged client-app change not live after this long */
export const UNDEPLOYED_HOURS = 3;

/** "Valid: from 2026-12-31T10:02:56 to 2027-01-03T10:02:56" → hours left. */
export function certHoursLeft(certInfo: string, now: Date): number | null {
  const m = certInfo.match(/Valid:\s+from\s+\S+\s+to\s+(\S+)/);
  if (!m) return null;
  // ssh-keygen prints the Mac's local time with no zone; Date reads a zoneless
  // ISO date-time as local time too.
  const to = new Date(m[1]);
  if (Number.isNaN(to.getTime())) return null;
  return (to.getTime() - now.getTime()) / HOUR;
}

export function mutagenIssues(rc: number | null, out: string): string[] {
  const issues: string[] = [];
  if (rc !== 0) issues.push(`mutagen exited ${rc ?? "without finishing"} — daemon down or session missing`);
  if (/Connected:\s*No/.test(out)) issues.push("an endpoint is disconnected");
  const err = out.match(/Last error:\s*(.+)/);
  if (err) issues.push(`last error: ${err[1].trim()}`);
  const c = out.match(/Conflicts:\s*([1-9]\d*)/);
  if (c) issues.push(`${c[1]} conflict(s) need a look`);
  if (/Status:\s*Halted/i.test(out)) issues.push("session halted");
  return issues;
}

/** Everything that is wrong right now. */
export function evaluatePublish(f: PublishFacts): PublishProblem[] {
  const now = new Date(f.now);
  const out: PublishProblem[] = [];

  if (f.flyAuthRc !== 0) {
    const expired = /expired|not authenticated|log in|login/i.test(f.flyAuthOut);
    out.push({
      key: "fly_auth",
      detail: expired
        ? "The Fly sign-in has expired. The sync's SSH certificate can't be renewed, and nothing can be deployed."
        : `Couldn't check the Fly sign-in (flyctl ${f.flyAuthRc ?? "timed out"}): ${f.flyAuthOut.trim().slice(0, 200)}`,
      fix: "In Terminal on the Mac mini: fly auth login",
    });
  }

  const left = certHoursLeft(f.certInfo, now);
  if (left === null || left < CERT_WARN_HOURS) {
    out.push({
      key: "fly_cert",
      detail:
        left === null
          ? "The Fly SSH certificate the sync uses is missing or unreadable."
          : left <= 0
            ? "The Fly SSH certificate the sync uses has EXPIRED, so nothing reaches the client app."
            : `The Fly SSH certificate the sync uses expires in ${Math.max(0, Math.round(left))}h and has not been renewed.`,
      fix: "Fix the Fly sign-in first if it is listed, then: ~/bin/fly-ssh-refresh.sh",
    });
  }

  const m = mutagenIssues(f.mutagenRc, f.mutagenOut);
  if (m.length) {
    out.push({
      key: "sync",
      detail: `The fm-plans sync to Fly is unhealthy: ${m.join("; ")}.`,
      fix: "cd ~/code/healwithshivanih-ads && ./scripts/fly-sync-guard.sh",
    });
  }

  const since = f.probeSince ? new Date(f.probeSince) : null;
  const settled = since && now.getTime() - since.getTime() > PROBE_STALE_HOURS * HOUR;
  if (settled) {
    const age = f.probeOnFly ? (now.getTime() - new Date(f.probeOnFly).getTime()) / HOUR : null;
    if (age === null || age > PROBE_STALE_HOURS) {
      out.push({
        key: "sync_stalled",
        detail:
          age === null
            ? "Changes on the Mac aren't reaching Fly: the sync check file never arrived. Menu and plan changes aren't live."
            : `Changes on the Mac haven't reached Fly for ${Math.round(age)}h. Menu and plan changes made since then aren't live.`,
        fix: "cd ~/code/healwithshivanih-ads && ./scripts/fly-sync-guard.sh",
      });
    }
  }

  const rel = f.releaseAt ? new Date(f.releaseAt).getTime() : null;
  if (rel !== null) {
    const waiting = f.appCommits.filter((c) => {
      const t = new Date(c.at).getTime();
      return t > rel && now.getTime() - t > UNDEPLOYED_HOURS * HOUR;
    });
    if (waiting.length) {
      const oldest = waiting[waiting.length - 1];
      const hrs = Math.round((now.getTime() - new Date(oldest.at).getTime()) / HOUR);
      out.push({
        key: "undeployed",
        detail:
          `${waiting.length} client-app change(s) merged into main aren't live yet (oldest ${hrs}h ago): ` +
          waiting
            .slice(0, 5)
            .map((c) => `${c.sha.slice(0, 7)} ${c.subject}`)
            .join("; "),
        fix: "cd ~/code/healwithshivanih-ads && git pull && ./scripts/deploy-fly.sh",
      });
    }
  }
  return out;
}

export interface PublishState {
  /** key → when it was first seen in the current streak */
  since: Partial<Record<PublishKey, string>>;
  /** key → when the coach was last emailed about it */
  emailed: Partial<Record<PublishKey, string>>;
}
export const EMPTY_PUBLISH_STATE: PublishState = { since: {}, emailed: {} };

/** Email again about a problem that is still there after this long. */
export const REMIND_HOURS = 12;
/** A problem must survive this long (two hourly runs) before it is emailed,
 *  so a deploy restart or a sleeping Mac waking up does not page anyone. */
export const CONFIRM_MINUTES = 50;

/** Which problems to email now, which cleared ones to report as fixed, and
 *  the next state. */
export function decidePublishEmail(
  prev: PublishState,
  problems: PublishProblem[],
  nowIso: string,
): { email: PublishProblem[]; cleared: PublishKey[]; next: PublishState } {
  const now = new Date(nowIso).getTime();
  const next: PublishState = { since: {}, emailed: {} };
  const email: PublishProblem[] = [];
  for (const p of problems) {
    const since = prev.since[p.key] ?? nowIso;
    next.since[p.key] = since;
    const last = prev.emailed[p.key];
    if (last) next.emailed[p.key] = last;
    const confirmed = now - new Date(since).getTime() >= CONFIRM_MINUTES * 60_000;
    const due = !last || now - new Date(last).getTime() >= REMIND_HOURS * HOUR;
    if (confirmed && due) {
      email.push(p);
      next.emailed[p.key] = nowIso;
    }
  }
  const open = new Set(problems.map((p) => p.key));
  const cleared = (Object.keys(prev.emailed) as PublishKey[]).filter((k) => !open.has(k));
  return { email, cleared, next };
}
