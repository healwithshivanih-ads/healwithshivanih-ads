"use server";

/**
 * Coach side of the follow-up questionnaires (src/lib/fmdb/questionnaires.ts):
 * ask, stop, fill in on a call, load. Asking sends nothing to the client.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import yaml from "js-yaml";
import { revalidatePath } from "next/cache";
import { dumpYaml } from "@/lib/fmdb/yaml-dump";
import { clientDir } from "@/lib/fmdb/client-thread";
import { loadResults, saveResult } from "@/lib/fmdb/questionnaire-store";
import {
  openAsk,
  parseAnswers,
  parseAsk,
  parseDifficulty,
  QUESTIONNAIRE_KINDS,
  type QuestionnaireAsk,
  type QuestionnaireKind,
  type QuestionnaireResult,
} from "@/lib/fmdb/questionnaires";

type Done = { ok: true } | { ok: false; error: string };

function read(clientId: string): { file: string; doc: Record<string, unknown> } | null {
  const dir = /^[a-z0-9][a-z0-9-]{0,63}$/i.test(clientId) ? clientDir(clientId) : null;
  if (!dir) return null;
  const file = path.join(dir, "client.yaml");
  try {
    return { file, doc: (yaml.load(fs.readFileSync(file, "utf8")) ?? {}) as Record<string, unknown> };
  } catch {
    return null;
  }
}

function write(clientId: string, c: { file: string; doc: Record<string, unknown> }, ask: QuestionnaireAsk) {
  c.doc.questionnaire_ask = { ...ask };
  const tmp = `${c.file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, dumpYaml(c.doc, { noRefs: true, sortKeys: false }), "utf8");
  fs.renameSync(tmp, c.file);
  revalidatePath(`/clients-v2/${clientId}/analyse`);
}

export interface QuestionnairePanelData {
  ok: true;
  /** waiting for the client, or null */
  open: QuestionnaireAsk | null;
  results: QuestionnaireResult[];
  hasApp: boolean;
  /** the Today card exists only on the new front */
  newFront: boolean;
}

export async function loadQuestionnairesAction(clientId: string): Promise<QuestionnairePanelData | { ok: false; error: string }> {
  const c = read(clientId);
  if (!c) return { ok: false, error: "client not found" };
  const results = loadResults(clientId);
  return {
    ok: true,
    open: openAsk(parseAsk(c.doc.questionnaire_ask), results),
    results,
    hasApp: !!c.doc.app_token,
    newFront: c.doc.app_shell === "v2",
  };
}

export async function askQuestionnaireAction(clientId: string, kind: QuestionnaireKind): Promise<Done> {
  const c = read(clientId);
  if (!c) return { ok: false, error: "client not found" };
  if (!QUESTIONNAIRE_KINDS.includes(kind)) return { ok: false, error: "unknown questionnaire" };
  if (!c.doc.app_token || c.doc.app_shell !== "v2") return { ok: false, error: "This client's app cannot show it. Fill it in together instead." };
  if (openAsk(parseAsk(c.doc.questionnaire_ask), loadResults(clientId))) return { ok: false, error: "Already waiting for an answer." };
  write(clientId, c, { id: `qa-${randomBytes(6).toString("hex")}`, kind, status: "open", asked_at: new Date().toISOString() });
  return { ok: true };
}

export async function stopQuestionnaireAction(clientId: string): Promise<Done> {
  const c = read(clientId);
  const ask = c && parseAsk(c.doc.questionnaire_ask);
  if (!c || !ask) return { ok: false, error: "Nothing is waiting." };
  write(clientId, c, { ...ask, status: "stopped" });
  return { ok: true };
}

/** Filled in together, on a call or in person. Closes an open ask for the same one. */
export async function fillQuestionnaireAction(
  clientId: string,
  kind: QuestionnaireKind,
  answersIn: (number | null)[],
  difficulty: number | null,
): Promise<Done> {
  const c = read(clientId);
  if (!c) return { ok: false, error: "client not found" };
  if (!QUESTIONNAIRE_KINDS.includes(kind)) return { ok: false, error: "unknown questionnaire" };
  const answers = parseAnswers(kind, answersIn);
  if (!answers) return { ok: false, error: "Answer every question first." };
  const open = openAsk(parseAsk(c.doc.questionnaire_ask), loadResults(clientId));
  const saved = saveResult(clientId, {
    ask_id: open?.kind === kind ? open.id : "",
    kind,
    answers,
    difficulty: parseDifficulty(kind, difficulty),
    by: "coach",
  });
  if (!saved) return { ok: false, error: "That did not save." };
  revalidatePath(`/clients-v2/${clientId}/analyse`);
  return { ok: true };
}
