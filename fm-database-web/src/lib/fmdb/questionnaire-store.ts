import "server-only";

/**
 * Questionnaire answers — the disk half. See questionnaires.ts for the shape.
 * Writes go to `_questionnaires.<this host>.jsonl` only; reads merge every
 * host's file. app-staging-action.py copies Fly's lines back to the Mac.
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import yaml from "js-yaml";
import { clientNow } from "./bp-store";
import { clientDir, currentHost } from "./client-thread";
import { foldResults, parseAsk, parseResultLines, type QuestionnaireAsk, type QuestionnaireResult } from "./questionnaires";

export function loadResults(clientId: string): QuestionnaireResult[] {
  const dir = clientDir(clientId);
  if (!dir) return [];
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const rows: QuestionnaireResult[] = [];
  for (const n of names) {
    if (!/^_questionnaires\.[a-z0-9]+\.jsonl$/.test(n)) continue;
    try {
      rows.push(...parseResultLines(fs.readFileSync(path.join(dir, n), "utf8")));
    } catch {
      /* the other host's copy still reads */
    }
  }
  return foldResults(rows);
}

export function loadAsk(clientId: string): QuestionnaireAsk | null {
  const dir = clientDir(clientId);
  if (!dir) return null;
  try {
    const doc = yaml.load(fs.readFileSync(path.join(dir, "client.yaml"), "utf8")) as Record<string, unknown> | null;
    return parseAsk(doc?.questionnaire_ask);
  } catch {
    return null;
  }
}

export function saveResult(
  clientId: string,
  input: Pick<QuestionnaireResult, "ask_id" | "kind" | "answers" | "difficulty" | "by">,
): QuestionnaireResult | null {
  const dir = clientDir(clientId);
  if (!dir) return null;
  const date = clientNow(clientId).date;
  const r: QuestionnaireResult = { id: `qn-${date}-${randomBytes(4).toString("hex")}`, ...input, date, ts: new Date().toISOString() };
  fs.appendFileSync(path.join(dir, `_questionnaires.${currentHost()}.jsonl`), JSON.stringify(r) + "\n", { encoding: "utf8", mode: 0o600 });
  return r;
}
