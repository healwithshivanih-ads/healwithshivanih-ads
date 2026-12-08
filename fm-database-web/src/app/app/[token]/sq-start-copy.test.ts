import { describe, expect, it } from "vitest";
import type { ClientAppData } from "@/lib/fmdb/client-app";
import { practicesLine } from "./sq-start";
import { statusLabel } from "./ochre-lab-pay";

type P = Pick<ClientAppData, "eft" | "sleep" | "breathwork" | "somatic">;
const breath = { name: "Slow breathing", practiceId: "b", when: "", why: "", rounds: 4, phases: [{ key: "in", label: "In", cue: "", secs: 4, action: "expand" }] } as unknown as ClientAppData["breathwork"];

// cl-911, 8 Dec 2026: the start sheet promised tapping and a sleep wind-down
// to a client with only breathing; the lab card pointed at a vault v2 lacks.
describe("v2 copy says only what this client has", () => {
  it("names only the practices on the plan", () => {
    const line = practicesLine({ eft: null, sleep: null, breathwork: breath, somatic: [] } as P);
    expect(line).toMatch(/^Breathing\./);
    expect(line).not.toMatch(/tapping|wind-down|coach's voice/i);
  });
  it("no practices → no line", () => {
    expect(practicesLine({ eft: null, sleep: null, breathwork: null, somatic: [] } as P)).toBeNull();
  });
  it("results-in points to Your results on v2, the vault on the old app", () => {
    expect(statusLabel("results_in", "v2")).toBe("Results are in. See Your results.");
    expect(statusLabel("results_in", null)).toMatch(/vault/);
  });
});
