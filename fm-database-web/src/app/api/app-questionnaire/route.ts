/**
 * POST /api/app-questionnaire — a follow-up questionnaire from the client app
 * (lib/fmdb/questionnaires.ts). The client is derived from the token, and the
 * answers must belong to the ask the coach opened.
 *
 * The coach's notice goes even when the save fails if the self-harm item is
 * above 0. The response never carries a score.
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveAppToken } from "@/lib/server-actions/letter-token";
import { allowDaily } from "@/lib/fmdb/rate-limit";
import { isCrisis, parseAnswers, parseDifficulty } from "@/lib/fmdb/questionnaires";
import { loadAsk, loadResults, saveResult } from "@/lib/fmdb/questionnaire-store";
import { notifyCoachOfQuestionnaire } from "@/lib/fmdb/questionnaire-notify";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status });

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return fail(400, "invalid JSON");
  }
  const token = typeof body?.token === "string" ? body.token : "";
  if (token.length < 16) return fail(401, "invalid token");
  if (!(await allowDaily("app-questionnaire", token, 12)).ok) return fail(429, "too many tries today");
  const lookup = await resolveAppToken(token);
  if (!lookup.ok) return fail(401, "invalid or expired link");

  const ask = loadAsk(lookup.client_id);
  if (!ask || ask.id !== body.ask_id) return fail(409, "this questionnaire is closed");
  const answers = parseAnswers(ask.kind, body.answers);
  if (!answers) return fail(400, "please answer every question");
  // A second tap, or a retry after a lost reply: already on the record.
  if (loadResults(lookup.client_id).some((r) => r.ask_id === ask.id)) return NextResponse.json({ ok: true });

  let saved = false;
  try {
    saved = !!saveResult(lookup.client_id, {
      ask_id: ask.id,
      kind: ask.kind,
      answers,
      difficulty: parseDifficulty(ask.kind, body.difficulty),
      by: "client",
    });
  } catch (err) {
    console.error("[app-questionnaire] save failed:", (err as Error).message);
  }
  const crisis = isCrisis(ask.kind, answers);
  if (saved || crisis) await notifyCoachOfQuestionnaire(lookup.client_id, ask.kind, answers, saved);
  return saved ? NextResponse.json({ ok: true }) : fail(500, "save failed");
}
