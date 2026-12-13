import { beforeEach, expect, it, vi } from "vitest";
import type { QuestionnaireResult } from "@/lib/fmdb/questionnaires";

let saved: Partial<QuestionnaireResult>[] = [];
let broken = false;
const notices: { answers: readonly number[]; saved: boolean }[] = [];
vi.mock("@/lib/server-actions/letter-token", () => ({ resolveAppToken: async () => ({ ok: true, client_id: "cl-910" }) }));
vi.mock("@/lib/fmdb/rate-limit", () => ({ allowDaily: async () => ({ ok: true }) }));
vi.mock("@/lib/fmdb/questionnaire-store", () => ({
  loadAsk: () => ({ id: "qa-1", kind: "phq9", status: "open", asked_at: "" }),
  loadResults: () => saved,
  saveResult: (_c: string, r: Partial<QuestionnaireResult>) => {
    if (broken) throw new Error("disk");
    saved.push(r);
    return r;
  },
}));
vi.mock("@/lib/fmdb/questionnaire-notify", () => ({
  notifyCoachOfQuestionnaire: async (_c: string, _k: string, answers: readonly number[], ok: boolean) => void notices.push({ answers, saved: ok }),
}));
const { POST } = await import("./route");

const send = async (body: object) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the route only reads .json()
  const res = await POST(new Request("http://x", { method: "POST", body: JSON.stringify({ token: "t".repeat(24), ask_id: "qa-1", ...body }) }) as any);
  return { status: res.status, body: await res.json() };
};
const calm = [1, 1, 0, 0, 0, 0, 0, 0, 0];
const crisis = [0, 0, 0, 0, 0, 0, 0, 0, 1];

beforeEach(() => {
  saved = [];
  broken = false;
  notices.length = 0;
});

it("saves, tells the coach once, and never returns a score", async () => {
  expect(await send({ answers: calm, difficulty: 1 })).toEqual({ status: 200, body: { ok: true } });
  expect(await send({ answers: calm, difficulty: 1 })).toEqual({ status: 200, body: { ok: true } });
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ ask_id: "qa-1", by: "client", difficulty: 1 });
  expect(notices).toHaveLength(1);
});
it("refuses a gap and a closed ask", async () => {
  expect((await send({ answers: calm.slice(1) })).status).toBe(400);
  expect((await send({ ask_id: "old", answers: calm })).status).toBe(409);
  expect(notices).toHaveLength(0);
});
it("question 9 reaches the coach even when the save fails", async () => {
  broken = true;
  expect((await send({ answers: crisis })).status).toBe(500);
  expect(notices).toEqual([{ answers: crisis, saved: false }]);
});
