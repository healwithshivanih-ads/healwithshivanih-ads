/**
 * The thread marker has two implementations: thread-marker.ts (the app's
 * WhatsApp + email recorders) and scripts/thread_marker.py (send-client-email.py,
 * the door for emails sent from chat). If they drift, a chat-sent email is
 * filed in a session of its own instead of the person's conversation. These
 * cases run both and require the same answer.
 *
 * Also pins send-client-email.py's contact gate to contact-gate.ts mayContact
 * for the three purposes it sends.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { mayContact, type ContactPurpose } from "./contact-gate";
import type { Lifecycle, LifecycleState } from "./lifecycle";
import { PY_TEST_TIMEOUT_MS, TEST_PYTHON } from "./test-python";
import { computeWindowStart, threadMarkerFor, type MarkerPlan } from "./thread-marker";

const SCRIPTS = path.resolve(process.cwd(), "scripts");

function pyMarker(plans: MarkerPlan[], clientId: string, now: string) {
  const r = spawnSync(
    TEST_PYTHON,
    [path.join(SCRIPTS, "thread_marker.py"), JSON.stringify({ plans, client_id: clientId, now })],
    { encoding: "utf-8" },
  );
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}

const plan = (o: Partial<Record<string, unknown>>): MarkerPlan => ({
  client_id: "cl-1",
  _bucket: "published",
  slug: "cl-1-v1",
  version: 1,
  plan_period_start: "2026-10-01",
  ...o,
});

const CASES: Array<{ name: string; plans: MarkerPlan[]; client: string; now: string }> = [
  { name: "no client id → prospect", plans: [], client: "", now: "2026-12-11T05:00:00Z" },
  { name: "no published plan → prospect month", plans: [plan({ _bucket: "draft" })], client: "cl-1", now: "2026-12-11T05:00:00Z" },
  { name: "first window", plans: [plan({})], client: "cl-1", now: "2026-10-20T10:00:00Z" },
  { name: "third window", plans: [plan({})], client: "cl-1", now: "2026-12-11T23:59:00Z" },
  { name: "window boundary day", plans: [plan({})], client: "cl-1", now: "2026-10-29T00:00:00Z" },
  { name: "plan not started yet", plans: [plan({ plan_period_start: "2027-01-05" })], client: "cl-1", now: "2026-12-11T05:00:00Z" },
  { name: "no start date → month", plans: [plan({ plan_period_start: undefined })], client: "cl-1", now: "2026-12-11T05:00:00Z" },
  { name: "status beats bucket", plans: [plan({ status: "superseded" })], client: "cl-1", now: "2026-12-11T05:00:00Z" },
  {
    name: "highest version wins, then latest updated_at",
    plans: [
      plan({ slug: "a", version: 1, updated_at: "2026-12-01T00:00:00Z" }),
      plan({ slug: "b", version: 2, updated_at: "2026-11-01T00:00:00Z", plan_period_start: "2026-11-15" }),
      plan({ slug: "c", version: 2, updated_at: "2026-11-20T00:00:00Z", plan_period_start: "2026-11-20" }),
    ],
    client: "cl-1",
    now: "2026-12-11T05:00:00Z",
  },
  { name: "other client's plan ignored", plans: [plan({ client_id: "cl-2" })], client: "cl-1", now: "2026-12-11T05:00:00Z" },
];

describe("thread marker: TS and Python agree", () => {
  for (const c of CASES) {
    it(c.name, () => {
      const ts = threadMarkerFor(c.plans, c.client, new Date(c.now));
      expect(pyMarker(c.plans, c.client, c.now)).toEqual(ts);
    }, PY_TEST_TIMEOUT_MS);
  }

  it("windows are 28 days anchored to the plan start", () => {
    expect(computeWindowStart("2026-10-01", new Date("2026-10-28T23:00:00Z"))).toBe("2026-10-01");
    expect(computeWindowStart("2026-10-01", new Date("2026-10-29T00:00:00Z"))).toBe("2026-10-29");
  });
});

describe("send-client-email.py contact gate matches mayContact", () => {
  const STATES: LifecycleState[] = ["archived", "maintenance", "active", "ending", "onboarding", "lapsed", "prospect"];
  const PURPOSES: ContactPurpose[] = ["reply", "transactional", "plan"];
  const lc = (state: LifecycleState, declined: boolean): Lifecycle =>
    ({ state, declined, optedOut: false, since: null, daysSinceEnd: null }) as unknown as Lifecycle;

  it("every state × purpose × declined", () => {
    const cases = STATES.flatMap((s) => PURPOSES.flatMap((p) => [false, true].map((d) => ({ s, p, d }))));
    const code =
      "import json,sys\n" +
      `sys.path.insert(0, ${JSON.stringify(SCRIPTS)})\n` +
      "import importlib.util\n" +
      `spec = importlib.util.spec_from_file_location('sce', ${JSON.stringify(path.join(SCRIPTS, "send-client-email.py"))})\n` +
      "m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)\n" +
      "cases = json.loads(sys.argv[1])\n" +
      "print(json.dumps([m.may_contact({'state': c['s'], 'declined': c['d']}, c['p'])[0] for c in cases]))\n";
    const r = spawnSync(TEST_PYTHON, ["-c", code, JSON.stringify(cases)], { encoding: "utf-8" });
    if (r.status !== 0) throw new Error(r.stderr);
    const py = JSON.parse(r.stdout) as boolean[];
    const ts = cases.map((c) => mayContact(lc(c.s, c.d), c.p).ok);
    expect(py).toEqual(ts);
  }, PY_TEST_TIMEOUT_MS);
});
