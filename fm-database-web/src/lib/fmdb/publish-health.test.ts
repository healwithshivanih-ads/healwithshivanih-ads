import { describe, expect, it } from "vitest";
import {
  certHoursLeft,
  decidePublishEmail,
  EMPTY_PUBLISH_STATE,
  evaluatePublish,
  mutagenIssues,
  type PublishFacts,
} from "./publish-health";

const NOW = "2026-12-31T12:00:00.000Z";
const localIso = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const certValidFor = (hours: number) =>
  `Type: ssh-ed25519-cert-v01@openssh.com user certificate\n        Valid: from ${localIso(new Date(Date.parse(NOW) - 3600_000))} to ${localIso(new Date(Date.parse(NOW) + hours * 3600_000))}\n`;
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3600_000).toISOString();

function healthy(): PublishFacts {
  return {
    flyAuthRc: 0,
    flyAuthOut: "someone@example.com",
    certInfo: certValidFor(60),
    mutagenRc: 0,
    mutagenOut: "Name: fm-plans\nAlpha:\n\tConnected: Yes\nBeta:\n\tConnected: Yes\nStatus: Watching for changes\n",
    probeOnFly: hoursAgo(1),
    probeSince: hoursAgo(48),
    releaseAt: hoursAgo(5),
    appCommits: [{ sha: "a".repeat(40), at: hoursAgo(10), subject: "older change" }],
    now: NOW,
  };
}

describe("evaluatePublish", () => {
  it("is quiet when everything works", () => {
    expect(evaluatePublish(healthy())).toEqual([]);
  });

  it("flags the 29 Dec 2026 failure: expired sign-in, cert running out, probe stuck, fix undeployed", () => {
    const f: PublishFacts = {
      ...healthy(),
      flyAuthRc: 1,
      flyAuthOut: "Error: your flyctl session has expired. Run `fly auth login` to log in again",
      certInfo: certValidFor(-2),
      probeOnFly: hoursAgo(20),
      appCommits: [{ sha: "dcd632ed".padEnd(40, "0"), at: hoursAgo(4), subject: "fix(client-app): menu download" }],
    };
    const keys = evaluatePublish(f).map((p) => p.key);
    expect(keys).toEqual(["fly_auth", "fly_cert", "sync_stalled", "undeployed"]);
    const auth = evaluatePublish(f)[0];
    expect(auth.detail).toMatch(/expired/);
    expect(auth.fix).toMatch(/fly auth login/);
  });

  it("warns when the cert is not being renewed, before it expires", () => {
    expect(evaluatePublish({ ...healthy(), certInfo: certValidFor(20) }).map((p) => p.key)).toEqual(["fly_cert"]);
    expect(evaluatePublish({ ...healthy(), certInfo: "" }).map((p) => p.key)).toEqual(["fly_cert"]);
  });

  it("does not call a just-merged change undeployed, nor one older than the release", () => {
    const f = { ...healthy(), appCommits: [{ sha: "b".repeat(40), at: hoursAgo(1), subject: "just merged" }] };
    expect(evaluatePublish(f)).toEqual([]);
  });

  it("gives a fresh install time for the first probe to arrive", () => {
    expect(evaluatePublish({ ...healthy(), probeOnFly: null, probeSince: hoursAgo(1) })).toEqual([]);
    expect(evaluatePublish({ ...healthy(), probeOnFly: null, probeSince: hoursAgo(5) }).map((p) => p.key)).toEqual(["sync_stalled"]);
  });
});

describe("mutagenIssues", () => {
  it("reads disconnects, errors and conflicts", () => {
    const out = "Connected: No\nLast error: ssh: handshake failed\nConflicts: 2\n";
    expect(mutagenIssues(0, out)).toHaveLength(3);
    expect(mutagenIssues(1, "")).toHaveLength(1);
    expect(mutagenIssues(0, "Connected: Yes\nStatus: Watching for changes")).toEqual([]);
  });
});

describe("certHoursLeft", () => {
  it("reads ssh-keygen's local-time validity", () => {
    expect(Math.round(certHoursLeft(certValidFor(60), new Date(NOW))!)).toBe(60);
    expect(certHoursLeft("nothing", new Date(NOW))).toBeNull();
  });
});

describe("decidePublishEmail", () => {
  const p = { key: "fly_auth" as const, detail: "expired", fix: "fly auth login" };
  it("waits for a second run, then emails, then reminds after 12h, then reports it fixed", () => {
    const r1 = decidePublishEmail(EMPTY_PUBLISH_STATE, [p], NOW);
    expect(r1.email).toEqual([]);
    const t2 = new Date(Date.parse(NOW) + 60 * 60_000).toISOString();
    const r2 = decidePublishEmail(r1.next, [p], t2);
    expect(r2.email).toEqual([p]);
    const t3 = new Date(Date.parse(t2) + 2 * 3600_000).toISOString();
    expect(decidePublishEmail(r2.next, [p], t3).email).toEqual([]);
    const t4 = new Date(Date.parse(t2) + 12 * 3600_000).toISOString();
    const r4 = decidePublishEmail(r2.next, [p], t4);
    expect(r4.email).toEqual([p]);
    const r5 = decidePublishEmail(r4.next, [], t4);
    expect(r5.cleared).toEqual(["fly_auth"]);
    expect(r5.next.emailed).toEqual({});
  });
  it("never reports as fixed what it never emailed about", () => {
    const r1 = decidePublishEmail(EMPTY_PUBLISH_STATE, [p], NOW);
    expect(decidePublishEmail(r1.next, [], NOW).cleared).toEqual([]);
  });
});
